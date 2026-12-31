#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PREFIX="myaitoolbox"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
if [[ "$DATA_HOME" != /* ]]; then
    DATA_HOME="$HOME/.local/share"
fi
DATA_DIR="$DATA_HOME/myaitoolbox/data"
BIN_DIR="$DATA_HOME/myaitoolbox/bin"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/myaitoolbox/local-apps"
SERVICES=(myjira myconfluence myslack)
umask 077

usage() {
    cat <<'USAGE'
Usage: manage-local-apps.sh <start|restart|stop|status|logs|enable|disable> [all|myjira|myconfluence|myslack]

Build and manage the local app servers with systemd --user.
The default target is all services.
USAGE
}

configure_service() {
    local service="$1"

    case "$service" in
        myjira)
            SERVICE_DIR="$PROJECT_ROOT/agenttools/myjira"
            SERVICE_PORT=8788
            SERVICE_DB="$DATA_DIR/myjira/myjira.db"
            ;;
        myconfluence)
            SERVICE_DIR="$PROJECT_ROOT/agenttools/myconfluence"
            SERVICE_PORT=8789
            SERVICE_DB="$DATA_DIR/myconfluence/myconfluence.db"
            ;;
        myslack)
            SERVICE_DIR="$PROJECT_ROOT/agenttools/myslack"
            SERVICE_PORT=8787
            SERVICE_DB="$DATA_DIR/myslack/myslack.db"
            ;;
        *)
            echo "Unknown service: $service" >&2
            return 1
            ;;
    esac

    SERVICE_BIN="$BIN_DIR/$service"
    SERVICE_WEB_DIR="$CACHE_DIR/$service/web/dist"
}

unit_name() {
    printf '%s-%s.service' "$UNIT_PREFIX" "$1"
}

unit_restart_marker() {
    printf '%s/.%s.needs-restart' "$UNIT_DIR" "$(unit_name "$1")"
}

unit_needs_restart() {
    [[ -f "$(unit_restart_marker "$1")" ]]
}

clear_unit_restart_marker() {
    rm -f "$(unit_restart_marker "$1")"
}

systemd_quote() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    value="${value//%/%%}"
    value="${value//\$/\$\$}"
    printf '"%s"' "$value"
}

require_user_systemd() {
    if ! command -v systemctl >/dev/null 2>&1; then
        echo "systemctl is required to manage local apps." >&2
        exit 1
    fi
    if ! systemctl --user show-environment >/dev/null 2>&1; then
        echo "The systemd user manager is unavailable. Run this command from a user session with its systemd bus." >&2
        exit 1
    fi
}

write_unit() {
    local service="$1"
    local unit_file="$2"
    configure_service "$service"

    cat > "$unit_file" <<UNIT
[Unit]
Description=myaitoolbox $service local app

[Service]
Type=simple
WorkingDirectory=$SERVICE_DIR
ExecStart=$(systemd_quote "$SERVICE_BIN") -addr 127.0.0.1:$SERVICE_PORT -db $(systemd_quote "$SERVICE_DB") -web-dir $(systemd_quote "$SERVICE_WEB_DIR")
UMask=0077
Restart=on-failure
RestartSec=2
TimeoutStopSec=15
KillMode=control-group
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
UNIT
}

install_units() {
    local service
    local unit_file
    local temp_file
    local marker_file

    mkdir -p "$UNIT_DIR"
    for service in "${SERVICES[@]}"; do
        unit_file="$UNIT_DIR/$(unit_name "$service")"
        marker_file="$(unit_restart_marker "$service")"
        temp_file="$unit_file.tmp.$$"
        write_unit "$service" "$temp_file"
        chmod 600 "$temp_file"
        if cmp -s "$temp_file" "$unit_file"; then
            rm -f "$temp_file"
        else
            : > "$marker_file"
            chmod 600 "$marker_file"
            mv -f "$temp_file" "$unit_file"
        fi
    done
    systemctl --user daemon-reload
}

build_service() {
    local service="$1"
    configure_service "$service"
    mkdir -p "$BIN_DIR" "$(dirname "$SERVICE_WEB_DIR")"
    install -d -m 700 "$(dirname "$SERVICE_DB")"

    echo "==> Building $service web UI in $SERVICE_WEB_DIR..."
    (
        cd "$SERVICE_DIR/web"
        if [[ ! -d node_modules ]]; then
            npm ci
        fi
        npm run build -- --outDir "$SERVICE_WEB_DIR" --emptyOutDir
    )

    echo "==> Installing $service server in $SERVICE_BIN..."
    (
        cd "$SERVICE_DIR"
        GOBIN="$BIN_DIR" go install "./cmd/$service"
    )
}

legacy_supervisor_pids() {
    local service="$1"
    local pid
    local args

    while IFS= read -r pid; do
        args="$(ps -ww -o args= -p "$pid" 2>/dev/null || true)"
        if [[ "$args" == *"$SCRIPT_DIR/manage-local-apps.sh __run $service"* ]]; then
            printf '%s\n' "$pid"
        fi
    done < <(pgrep -f "manage-local-apps[.]sh __run $service" || true)
}

application_pids() {
    local service="$1"
    local pattern
    local pid
    local args

    configure_service "$service"
    pattern="[/]$service -addr (127\\.0\\.0\\.1|0\\.0\\.0\\.0):$SERVICE_PORT"
    while IFS= read -r pid; do
        args="$(ps -ww -o args= -p "$pid" 2>/dev/null || true)"
        if [[ "$args" == *"-db $SERVICE_DB" || "$args" == *"-db $SERVICE_DB "* ]]; then
            printf '%s\n' "$pid"
        fi
    done < <(pgrep -f "$pattern" || true)
}

legacy_launcher_pids() {
    local service="$1"
    local pid
    local cwd

    [[ "$service" == "myjira" ]] || return 0
    while IFS= read -r pid; do
        cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
        if [[ "$cwd" == "$PROJECT_ROOT/agenttools/myjira" || "$cwd" == "$PROJECT_ROOT/agenttools/myjira/web" ]]; then
            printf '%s\n' "$pid"
        fi
    done < <(pgrep -f '[s]tart-or-restart-myjira8788[.]sh' || true)
}

stop_processes() {
    local label="$1"
    local pids="$2"
    local lookup_function="$3"
    local service="$4"

    if [[ -z "$pids" ]]; then
        return
    fi

    echo "==> Stopping $label: $pids"
    kill $pids 2>/dev/null || true
    for _ in {1..30}; do
        if [[ -z "$($lookup_function "$service")" ]]; then
            return
        fi
        sleep 0.1
    done

    pids="$($lookup_function "$service")"
    if [[ -n "$pids" ]]; then
        echo "==> Force stopping $label: $pids"
        kill -KILL $pids 2>/dev/null || true
    fi
}

stop_legacy_processes() {
    local service="$1"
    local pids

    pids="$(legacy_supervisor_pids "$service")"
    stop_processes "previous $service supervisor" "$pids" legacy_supervisor_pids "$service"
    pids="$(legacy_launcher_pids "$service")"
    stop_processes "previous $service launcher" "$pids" legacy_launcher_pids "$service"
    pids="$(application_pids "$service")"
    stop_processes "previous $service app process" "$pids" application_pids "$service"
}

start_service() {
    local service="$1"
    local unit

    unit="$(unit_name "$service")"
    if systemctl --user is-active --quiet "$unit"; then
        if unit_needs_restart "$service"; then
            build_service "$service"
            systemctl --user restart "$unit"
            clear_unit_restart_marker "$service"
            echo "==> Restarted $service to apply the updated systemd unit."
            return
        fi
        echo "==> $service is already active ($unit)."
        return
    fi

    build_service "$service"
    stop_legacy_processes "$service"
    systemctl --user start "$unit"
    clear_unit_restart_marker "$service"
    echo "==> Started $service with systemd --user."
}

restart_service() {
    local service="$1"
    local unit

    unit="$(unit_name "$service")"
    build_service "$service"
    if ! systemctl --user is-active --quiet "$unit"; then
        stop_legacy_processes "$service"
    fi
    systemctl --user restart "$unit"
    clear_unit_restart_marker "$service"
    echo "==> Restarted $service with systemd --user."
}

stop_service() {
    local service="$1"
    local unit

    unit="$(unit_name "$service")"
    systemctl --user stop "$unit"
    stop_legacy_processes "$service"
    clear_unit_restart_marker "$service"
    echo "==> Stopped $service."
}

enable_service() {
    local service="$1"
    local unit

    unit="$(unit_name "$service")"
    if systemctl --user is-active --quiet "$unit"; then
        if unit_needs_restart "$service"; then
            build_service "$service"
            systemctl --user restart "$unit"
            clear_unit_restart_marker "$service"
        fi
    else
        build_service "$service"
        stop_legacy_processes "$service"
    fi
    systemctl --user enable --now "$unit"
    clear_unit_restart_marker "$service"
    echo "==> Enabled $service for the user manager and started it now."
}

disable_service() {
    local service="$1"
    local unit

    unit="$(unit_name "$service")"
    systemctl --user disable --now "$unit"
    stop_legacy_processes "$service"
    clear_unit_restart_marker "$service"
    echo "==> Disabled $service for the user manager."
}

status_service() {
    local service="$1"
    local unit
    local load_state
    local active_state
    local sub_state
    local unit_file_state
    local unit_update

    configure_service "$service"
    unit="$(unit_name "$service")"
    load_state="$(systemctl --user show "$unit" -p LoadState --value)"
    active_state="$(systemctl --user show "$unit" -p ActiveState --value)"
    sub_state="$(systemctl --user show "$unit" -p SubState --value)"
    unit_file_state="$(systemctl --user show "$unit" -p UnitFileState --value)"
    unit_update="current"
    if unit_needs_restart "$service"; then
        unit_update="pending"
    fi
    echo "==> $service: unit=$load_state, service=$active_state/$sub_state, autostart=$unit_file_state, unit-update=$unit_update, address=127.0.0.1:$SERVICE_PORT"
}

logs_selected() {
    local service
    local args=()

    for service in "$@"; do
        args+=(--unit "$(unit_name "$service")")
    done
    journalctl --user "${args[@]}" --lines=100 --follow
}

if [[ "$#" -lt 1 || "$#" -gt 2 ]]; then
    usage >&2
    exit 2
fi

ACTION="$1"
TARGET="${2:-all}"

case "$ACTION" in
    start|restart|stop|status|logs|enable|disable) ;;
    *)
        usage >&2
        exit 2
        ;;
esac

case "$TARGET" in
    all)
        SELECTED_SERVICES=("${SERVICES[@]}")
        ;;
    myjira|myconfluence|myslack)
        SELECTED_SERVICES=("$TARGET")
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac

require_user_systemd
install_units

if [[ "$ACTION" == "logs" ]]; then
    logs_selected "${SELECTED_SERVICES[@]}"
    exit
fi

for service in "${SELECTED_SERVICES[@]}"; do
    case "$ACTION" in
        start) start_service "$service" ;;
        restart) restart_service "$service" ;;
        stop) stop_service "$service" ;;
        status) status_service "$service" ;;
        enable) enable_service "$service" ;;
        disable) disable_service "$service" ;;
    esac
done
