#!/usr/bin/env bash
set -euo pipefail
cd /home/ubuntu/megamart
mkdir -p backups logs
DB_URL=$(grep -m1 '^DATABASE_URL=' server/.env.prod | cut -d= -f2- | tr -d '"' | tr -d '\r')
OUT="backups/backup-$(date +%Y%m%d-%H%M%S).sql.gz"
docker run --rm --network host -e PGURL="$DB_URL" postgres:17-alpine sh -c 'pg_dump --no-owner --no-privileges "$PGURL"' 2>backups/.last.err | gzip > "$OUT"
gzip -t "$OUT"
COUNT=$(gzip -dc "$OUT" | grep -c "PostgreSQL database dump" || true)
if [ "${COUNT:-0}" -lt 1 ]; then
  echo "$(date -Is) backup FAILED: $(head -2 backups/.last.err)" >> logs/backup.log
  rm -f "$OUT"
  exit 1
fi
echo "$(date -Is) backup ok $(du -h "$OUT" | cut -f1) $OUT" >> logs/backup.log
find backups -name 'backup-*.sql.gz' -mtime +14 -delete
