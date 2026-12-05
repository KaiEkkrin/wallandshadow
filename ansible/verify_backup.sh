#!/usr/bin/env bash
# =============================================================================
# Prove an encrypted database backup restores: decrypt it, restore it into a
# scratch database, count the rows in the main tables, then drop the scratch
# database.
#
# Usage (on your own machine, e.g. in the dev container):
#   ansible/verify_backup.sh wallandshadow-YYYYMMDD-HHMMSS.sql.gz.gpg
#
# It prompts for the backup passphrase. Use the copy from your password
# manager, not the one on the server: the point is to prove the off-server
# copy works. Set BACKUP_PASSPHRASE in the environment to skip the prompt.
#
# The restore runs with psql, createdb and dropdb, connecting as
# PGUSER (default postgres) to PGHOST (default localhost); the dump's objects
# are owned by the `was` role, which must exist (it does in the dev
# container). Set KEEP_DB=1 to keep the scratch database for a closer look.
# See docs/SERVER_OPERATIONS.md, "Restoring the database from a backup".
# =============================================================================

set -euo pipefail

if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 <backup.sql.gz.gpg>" >&2
  exit 2
fi
BACKUP=$1

export PGHOST=${PGHOST:-localhost}
export PGUSER=${PGUSER:-postgres}
SCRATCH_DB=wallandshadow_restore_check

if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  read -rsp "Backup passphrase: " BACKUP_PASSPHRASE
  echo
fi

if psql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$SCRATCH_DB'" | grep -q 1; then
  echo "Database $SCRATCH_DB already exists; drop it first (dropdb $SCRATCH_DB)" >&2
  exit 1
fi

createdb -O was "$SCRATCH_DB"
if [ "${KEEP_DB:-0}" != 1 ]; then
  trap 'dropdb "$SCRATCH_DB"' EXIT
fi

echo "Decrypting and restoring $BACKUP into $SCRATCH_DB..."
# The passphrase goes in on file descriptor 3, never on a command line. gpg
# fails on a wrong passphrase or a damaged or tampered file, and pipefail
# carries that failure through.
gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback \
  --passphrase-fd 3 --decrypt "$BACKUP" 3<<<"$BACKUP_PASSPHRASE" |
  gunzip |
  psql -q -v ON_ERROR_STOP=1 -d "$SCRATCH_DB" >/dev/null

echo "Restored. Row counts:"
psql -d "$SCRATCH_DB" -c "
  SELECT 'users' AS table_name, count(*) FROM users
  UNION ALL SELECT 'adventures', count(*) FROM adventures
  UNION ALL SELECT 'maps', count(*) FROM maps
  UNION ALL SELECT 'map_changes', count(*) FROM map_changes
  UNION ALL SELECT 'images', count(*) FROM images"

if [ "${KEEP_DB:-0}" = 1 ]; then
  echo "Kept $SCRATCH_DB; drop it with: dropdb $SCRATCH_DB"
else
  echo "Dropping $SCRATCH_DB."
fi
