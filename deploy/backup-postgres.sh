#!/usr/bin/env bash
#
# Dump the production Postgres database running in Docker.
#
# Required environment variables:
#   PG_USER   Postgres user to dump as
#   PG_DB     database to dump
#
# Optional environment variables:
#   BACKUP_DIR      where dumps are written (default: /var/backups/remi)
#   RETENTION_DAYS  delete dumps older than this many days (default: 14)
#   PG_CONTAINER    Postgres container name (default: remi-postgres-prod)
#
# Install as /usr/local/bin/remi-backup-postgres.sh and run it from
# remi-backup.service (see remi-backup.timer for the schedule). Keep the
# values in /etc/remi-backup.env, root-owned and mode 600.
set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/remi}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
PG_CONTAINER="${PG_CONTAINER:-remi-postgres-prod}"
PG_USER="${PG_USER:-}"
PG_DB="${PG_DB:-}"

if [[ -z "$PG_USER" || -z "$PG_DB" ]]; then
  echo "remi-backup: PG_USER and PG_DB must be set" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

stamp="$(date +%F-%H%M)"
tmp="$BACKUP_DIR/remi-$stamp.dump.tmp"
final="$BACKUP_DIR/remi-$stamp.dump"

cleanup() {
  rm -f "$tmp"
}
trap cleanup EXIT

# Never echo the command: the container env may contain credentials.
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -Fc "$PG_DB" >"$tmp"

size="$(stat -c %s "$tmp")"
if ((size < 1024)); then
  echo "remi-backup: dump is suspiciously small (${size} bytes); keeping no file" >&2
  exit 1
fi

mv "$tmp" "$final"
chmod 600 "$final"
echo "remi-backup: wrote $final (${size} bytes)"

find "$BACKUP_DIR" -maxdepth 1 -type f -name 'remi-*.dump' \
  -mtime +"$RETENTION_DAYS" -delete

# TODO: copy off-box. A local dump does not survive disk or host loss;
# add rclone/rsync (or a second timer) to push $BACKUP_DIR elsewhere.
