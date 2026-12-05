#!/bin/sh
# Backup harian PolarBear (PostgreSQL/TimescaleDB) — format custom pg_dump, simpan 7 versi.
# Dijalankan oleh service `backup` di docker-compose (loop 24 jam).
set -e

DB_HOST="${DB_HOST:-db}"
DB_PORT="${DB_PORT:-5432}"
DB_USER="${DB_USER:-polarbear}"
DB_NAME="${DB_NAME:-polarbear}"
DIR="${BACKUP_DIR:-/backups}"
KEEP=7

mkdir -p "$DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
FILE="$DIR/polarbear_${STAMP}.dump"

echo "[backup] mulai: $FILE"
pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -Fc -f "$FILE"
echo "[backup] selesai: $(du -h "$FILE" | cut -f1)"

# buang yang lebih lama dari KEEP versi
ls -1t "$DIR"/polarbear_*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  echo "[backup] hapus lama: $old"
  rm -f "$old"
done

echo "[backup] restore: docker compose exec -T db pg_restore -U polarbear -d polarbear --clean --if-exists < <file>.dump"
