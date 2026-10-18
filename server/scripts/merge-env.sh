#!/usr/bin/env bash
set -euo pipefail

ENV_FILE=".env"
EXAMPLE_FILE=".env.example"

if [ ! -f "$EXAMPLE_FILE" ]; then
  echo "Error: $EXAMPLE_FILE not found in $(pwd)"
  echo "Run this script from the server/ directory."
  exit 1
fi

generate_jwt_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

if [ ! -f "$ENV_FILE" ]; then
  cp "$EXAMPLE_FILE" "$ENV_FILE"
  # The example ships JWT_SECRET empty on purpose (dotenv does not expand
  # shell substitutions). Fill it with a real secret so the first run boots.
  if grep -qE '^JWT_SECRET=$' "$ENV_FILE"; then
    secret="$(generate_jwt_secret)"
    sed -i.bak "s|^JWT_SECRET=.*|JWT_SECRET=$secret|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
    echo "  Generated a random JWT_SECRET"
  fi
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
    value="$rest"
    if [ "$key" = "JWT_SECRET" ] && [ -z "$value" ]; then
      value="$(generate_jwt_secret)"
    fi
    echo "$key=$value" >> "$ENV_FILE"
    echo "  Added: $key=$value"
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
