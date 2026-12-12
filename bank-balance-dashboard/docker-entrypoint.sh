#!/bin/sh
set -eu

DATA_DIR="${DATA_DIR:-/app/data}"
LEDGER_FILE="${DATA_FILE:-$DATA_DIR/ledger.json}"
LOCAL_DEMO_FILE="${LEDGER_FILE}.demo"
SEED_DEMO_FILE="${DEMO_LEDGER_FILE:-/app/seed/ledger.json.demo}"

mkdir -p "$(dirname "$LEDGER_FILE")"

# First-run setup: move ledger.json.demo -> ledger.json if ledger.json does not exist yet
if [ ! -f "$LEDGER_FILE" ]; then
  if [ -f "$LOCAL_DEMO_FILE" ]; then
    echo "First run: moving $LOCAL_DEMO_FILE to $LEDGER_FILE"
    mv "$LOCAL_DEMO_FILE" "$LEDGER_FILE"
  elif [ -f "$SEED_DEMO_FILE" ]; then
    echo "First run: seeding $LEDGER_FILE from $SEED_DEMO_FILE"
    cp "$SEED_DEMO_FILE" "$LEDGER_FILE"
  fi
fi

exec "$@"
