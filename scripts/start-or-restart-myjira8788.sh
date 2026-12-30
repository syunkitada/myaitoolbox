#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PORT=8788
DB_PATH="$PROJECT_ROOT/agenttools/myjira/myjira.db"
PROCESS_PATTERN="[/]myjira -addr 0.0.0.0:$PORT -db $DB_PATH"

if pgrep -f "$PROCESS_PATTERN" >/dev/null; then
    PIDS=$(pgrep -f "$PROCESS_PATTERN" || true)
    echo "==> Stopping myjira on port $PORT: $PIDS"
    kill $PIDS
    exit 0
fi

cd "$PROJECT_ROOT/agenttools/myjira/web"
npm run build
cd "$PROJECT_ROOT/agenttools/myjira"
go build -o ./myjira ./cmd/myjira
while true; do
    echo "==> Starting myjira on 0.0.0.0:$PORT..."
    ./myjira -addr "0.0.0.0:$PORT" -db "$DB_PATH"
    echo "==> myjira stopped, restarting..."
    sleep 1
done
