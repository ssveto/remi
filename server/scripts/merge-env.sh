#!/usr/bin/env bash
set -euo pipefail

ENV_FILE=".env"
EXAMPLE_FILE=".env.example"

if [ ! -f "$EXAMPLE_FILE" ]; then
  echo "Error: $EXAMPLE_FILE not found in $(pwd)"
  echo "Run this script from the server/ directory."
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  cp "$EXAMPLE_FILE" "$ENV_FILE"
  echo "Created $ENV_FILE from $EXAMPLE_FILE (first-time setup)"
  exit 0
fi

# ── Add new vars ──
added=0
skipped=0

while IFS='=' read -r key rest; do
  [[ -z "$key" || "$key" =~ ^[[:space:]]*# ]] && continue

  if grep -qF "$key=" "$ENV_FILE" 2>/dev/null; then
    skipped=$((skipped + 1))
  else
    echo "$key=$rest" >> "$ENV_FILE"
    echo "  Added: $key=$rest"
    added=$((added + 1))
  fi
done < <(grep -E '^[A-Z_]+=' "$EXAMPLE_FILE")

# ── Warn about stale vars ──
while IFS='=' read -r key rest; do
  [[ -z "$key" || "$key" =~ ^[[:space:]]*# ]] && continue
  if ! grep -qF "$key=" "$EXAMPLE_FILE" 2>/dev/null; then
    echo "  Warning: '$key' is in $ENV_FILE but not in $EXAMPLE_FILE (may be obsolete)"
  fi
done < <(grep -E '^[A-Z_]+=' "$ENV_FILE")

echo "Done. $added added, $skipped already present."
