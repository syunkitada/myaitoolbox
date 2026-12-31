#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

ROLE="controller"
DETACHED_CONTROLLER=0
if [[ "${1:-}" == "__run" ]]; then
    ROLE="supervisor"
    PORT="${2:-}"
    MYBOX_BIN="${3:-}"
    ACTION="__run"
elif [[ "${1:-}" == "__manage" ]]; then
    PORT="${2:-}"
    ACTION="${3:-}"
    MYBOX_BIN="${4:-}"
    DETACHED_CONTROLLER=1
else
    PORT="${1:-}"
    ACTION="${2:-restart}"
    MYBOX_BIN=""
fi

case "$PORT" in
    1111)
        HOST="127.0.0.1"
        ;;
    1112)
        HOST="0.0.0.0"
        ;;
    *)
        echo "Usage: $0 <1111|1112> [start|restart|stop|status|logs]" >&2
        exit 2
        ;;
esac

STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
if [[ "$STATE_HOME" != /* ]]; then
    STATE_HOME="$HOME/.local/state"
fi
STATE_DIR="$STATE_HOME/myaitoolbox/mybox"
PID_FILE="$STATE_DIR/mybox-$PORT.pid"
LOCK_DIR="$STATE_DIR/mybox-$PORT.lock"
LOG_FILE="$STATE_DIR/mybox-$PORT.log"
umask 077

process_command() {
    ps -ww -p "$1" -o command= 2>/dev/null || true
}

process_is_running() {
    local pid="$1"
    local state

    kill -0 "$pid" 2>/dev/null || return 1
    state="$(ps -p "$pid" -o stat= 2>/dev/null || true)"
    [[ -n "$state" && "$state" != Z* ]]
}

supervisor_is_running() {
    local pid="$1"
    local command

    [[ "$pid" =~ ^[0-9]+$ ]] || return 1
    process_is_running "$pid" || return 1
    command="$(process_command "$pid")"
    [[ "$command" == *"mybox-manage.sh __run $PORT "* ]]
}

controller_is_running() {
    local pid="$1"
    local command

    [[ "$pid" =~ ^[0-9]+$ ]] || return 1
    process_is_running "$pid" || return 1
    command="$(process_command "$pid")"
    [[ "$command" == *"mybox-manage.sh $PORT"* || \
        "$command" == *"mybox-manage.sh __manage $PORT "* ]]
}

write_pid_file() {
    local temp_file="$PID_FILE.tmp.$$"
    printf '%s\n' "$$" > "$temp_file"
    mv -f "$temp_file" "$PID_FILE"
}

supervisor_cleanup() {
    local recorded_pid=""

    trap - EXIT TERM INT HUP
    if [[ -n "${CHILD_PID:-}" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
        kill -TERM "$CHILD_PID" 2>/dev/null || true
        for _ in {1..150}; do
            if ! process_is_running "$CHILD_PID"; then
                break
            fi
            sleep 0.1
        done
        if process_is_running "$CHILD_PID"; then
            kill -KILL "$CHILD_PID" 2>/dev/null || true
        fi
        wait "$CHILD_PID" 2>/dev/null || true
    fi

    if [[ -r "$PID_FILE" ]]; then
        IFS= read -r recorded_pid < "$PID_FILE" || true
        if [[ "$recorded_pid" == "$$" ]]; then
            rm -f "$PID_FILE"
        fi
    fi
}

run_supervisor() {
    CHILD_PID=""

    if [[ ! -x "$MYBOX_BIN" ]]; then
        echo "mybox executable is unavailable: $MYBOX_BIN" >&2
        exit 1
    fi
    mkdir -p "$STATE_DIR"
    chmod 700 "$STATE_DIR"
    trap supervisor_cleanup EXIT
    trap 'exit 0' TERM INT HUP
    write_pid_file
    cd "$PROJECT_ROOT"

    while :; do
        echo "==> Starting mybox on $HOST:$PORT..."
        "$MYBOX_BIN" serve --host "$HOST" --port "$PORT" &
        CHILD_PID=$!
        wait "$CHILD_PID" || true
        CHILD_PID=""
        echo "==> mybox exited on port $PORT; restarting in 1 second."
        sleep 1 &
        CHILD_PID=$!
        wait "$CHILD_PID" || true
        CHILD_PID=""
    done
}

release_lock() {
    local owner=""
    if [[ -r "$LOCK_DIR/owner" ]]; then
        IFS= read -r owner < "$LOCK_DIR/owner" || true
    fi
    if [[ "$owner" == "$$" ]]; then
        rm -f "$LOCK_DIR/owner"
        rmdir "$LOCK_DIR" 2>/dev/null || true
    fi
}

acquire_lock() {
    local attempts=0
    local owner
    local stale_dir

    while ! mkdir "$LOCK_DIR" 2>/dev/null; do
        owner=""
        if [[ -r "$LOCK_DIR/owner" ]]; then
            IFS= read -r owner < "$LOCK_DIR/owner" || true
        fi
        if [[ "$owner" =~ ^[0-9]+$ ]] && ! controller_is_running "$owner"; then
            stale_dir="$LOCK_DIR.stale.$$"
            if mv "$LOCK_DIR" "$stale_dir" 2>/dev/null; then
                rm -f "$stale_dir/owner"
                rmdir "$stale_dir" 2>/dev/null || true
                continue
            fi
        fi
        if ((attempts >= 300)); then
            echo "Another mybox management command holds the lock: $LOCK_DIR" >&2
            return 1
        fi
        sleep 0.1
        attempts=$((attempts + 1))
    done

    printf '%s\n' "$$" > "$LOCK_DIR/owner"
    trap release_lock EXIT
}

stop_pid() {
    local pid="$1"
    local label="$2"
    local max_attempts="${3:-50}"
    local attempt

    [[ "$pid" =~ ^[0-9]+$ ]] || return 0
    kill "$pid" 2>/dev/null || return 0
    echo "==> Stopping $label: $pid"
    for ((attempt = 0; attempt < max_attempts; attempt++)); do
        if ! process_is_running "$pid"; then
            return 0
        fi
        sleep 0.1
    done
    echo "==> Force stopping $label: $pid"
    kill -KILL "$pid" 2>/dev/null || true
}

stop_managed_supervisor() {
    local pid=""

    if [[ -r "$PID_FILE" ]]; then
        IFS= read -r pid < "$PID_FILE" || true
    fi
    if supervisor_is_running "$pid"; then
        stop_pid "$pid" "mybox supervisor on port $PORT" 200
        if supervisor_is_running "$pid"; then
            echo "The mybox supervisor did not stop: $pid" >&2
            return 1
        fi
    fi
    rm -f "$PID_FILE"
}

legacy_launcher_pids() {
    local pid
    local command
    local legacy_name="start-or-restart-mybox${PORT}.sh"
    local legacy_path="$SCRIPT_DIR/$legacy_name"

    while read -r pid command; do
        case "$command" in
            bash\ "$legacy_path"*|*/bash\ "$legacy_path"*|\
            bash\ ./scripts/"$legacy_name"*|*/bash\ ./scripts/"$legacy_name"*|\
            bash\ scripts/"$legacy_name"*|*/bash\ scripts/"$legacy_name"*|\
            bash\ ./"$legacy_name"*|*/bash\ ./"$legacy_name"*)
                printf '%s\n' "$pid"
                ;;
        esac
    done < <(ps -ww -ax -o pid= -o command=)
}

stop_legacy_launchers() {
    local pid
    while IFS= read -r pid; do
        [[ -n "$pid" ]] || continue
        stop_pid "$pid" "legacy mybox launcher on port $PORT"
    done < <(legacy_launcher_pids)
}

mybox_process_pids() {
    local host_pattern="${HOST//./\\.}"
    pgrep -f "[m]ybox serve --host $host_pattern --port $PORT" || true
}

stop_unmanaged_mybox_processes() {
    local pid
    while IFS= read -r pid; do
        [[ -n "$pid" ]] || continue
        stop_pid "$pid" "unmanaged mybox process on port $PORT" 200
    done < <(mybox_process_pids)
}

start_supervisor() {
    local new_pid
    local recorded_pid=""

    : >> "$LOG_FILE"
    chmod 600 "$LOG_FILE"
    nohup "$BASH" "$SCRIPT_PATH" __run "$PORT" "$MYBOX_BIN" >> "$LOG_FILE" 2>&1 < /dev/null &
    new_pid=$!
    for _ in {1..50}; do
        if [[ -r "$PID_FILE" ]]; then
            IFS= read -r recorded_pid < "$PID_FILE" || true
            if [[ "$recorded_pid" == "$new_pid" ]] && supervisor_is_running "$new_pid"; then
                echo "==> Started mybox on port $PORT (PID $new_pid)."
                echo "==> Log: $LOG_FILE"
                return 0
            fi
        fi
        if ! kill -0 "$new_pid" 2>/dev/null; then
            break
        fi
        sleep 0.1
    done

    echo "The mybox supervisor did not start on port $PORT. Log: $LOG_FILE" >&2
    tail -n 50 "$LOG_FILE" >&2 || true
    return 1
}

if [[ "$ROLE" == "supervisor" ]]; then
    run_supervisor
    exit 0
fi

case "$ACTION" in
    start|restart|stop|status|logs)
        ;;
    *)
        echo "Usage: $0 <1111|1112> [start|restart|stop|status|logs]" >&2
        exit 2
        ;;
esac

if [[ "$ACTION" == "logs" ]]; then
    if [[ ! -f "$LOG_FILE" ]]; then
        echo "No mybox log exists for port $PORT: $LOG_FILE" >&2
        exit 1
    fi
    tail -n 100 -f "$LOG_FILE"
    exit 0
fi

if [[ "$ACTION" == "status" ]]; then
    pid=""
    if [[ -r "$PID_FILE" ]]; then
        IFS= read -r pid < "$PID_FILE" || true
    fi
    if supervisor_is_running "$pid"; then
        echo "mybox supervisor is running on port $PORT (PID $pid)."
        echo "Log: $LOG_FILE"
        exit 0
    fi
    echo "mybox supervisor is not running on port $PORT."
    exit 1
fi

for command_name in nohup ps pgrep; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
        echo "$command_name is required to manage mybox." >&2
        exit 1
    fi
done

if [[ "$ACTION" != "stop" ]]; then
    if [[ -z "$MYBOX_BIN" ]]; then
        if ! MYBOX_BIN="$(command -v mybox)" || [[ "$MYBOX_BIN" != /* ]]; then
            echo "mybox must be installed and available at an absolute path in PATH." >&2
            exit 1
        fi
    elif [[ ! -x "$MYBOX_BIN" ]]; then
        echo "mybox executable is unavailable: $MYBOX_BIN" >&2
        exit 1
    fi
fi

if [[ ("$ACTION" == "start" || "$ACTION" == "restart") && "$DETACHED_CONTROLLER" == "0" ]]; then
    mkdir -p "$STATE_DIR"
    chmod 700 "$STATE_DIR"
    : >> "$LOG_FILE"
    chmod 600 "$LOG_FILE"
    nohup "$BASH" "$SCRIPT_PATH" __manage "$PORT" "$ACTION" "$MYBOX_BIN" >> "$LOG_FILE" 2>&1 < /dev/null &
    echo "==> Queued mybox $ACTION on port $PORT (management PID $!)."
    echo "==> Check progress with: $SCRIPT_PATH $PORT status"
    echo "==> Log: $LOG_FILE"
    exit 0
fi

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
acquire_lock

if [[ "$ACTION" == "start" ]]; then
    pid=""
    if [[ -r "$PID_FILE" ]]; then
        IFS= read -r pid < "$PID_FILE" || true
    fi
    if supervisor_is_running "$pid"; then
        stop_legacy_launchers
        echo "mybox is already running on port $PORT (PID $pid)."
        exit 0
    fi
fi

stop_managed_supervisor
stop_legacy_launchers
stop_unmanaged_mybox_processes

if [[ "$ACTION" == "stop" ]]; then
    echo "==> Stopped mybox on port $PORT."
    exit 0
fi

start_supervisor
