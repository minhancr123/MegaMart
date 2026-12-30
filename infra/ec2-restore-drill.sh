#!/usr/bin/env bash
set -euo pipefail
cd /home/ubuntu/megamart
mkdir -p logs
LOG=logs/restore-drill.log
LATEST=$(ls -1t backups/backup-*.sql.gz 2>/dev/null | head -1 || true)
if [ -z "$LATEST" ]; then echo "$(date -Is) restore-drill FAILED: no backup" >> "$LOG"; exit 1; fi
if ! gzip -t "$LATEST"; then echo "$(date -Is) restore-drill FAILED: corrupt backup $LATEST" >> "$LOG"; exit 1; fi
docker rm -f mm-restore-drill >/dev/null 2>&1 || true
docker run -d --rm --name mm-restore-drill \
  -e POSTGRES_USER=drill -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=drill \
  -p 127.0.0.1:55443:5432 postgres:17-alpine >/dev/null
trap 'docker rm -f mm-restore-drill >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 30); do
  docker exec mm-restore-drill pg_isready -U drill -d drill >/dev/null 2>&1 && break
  sleep 1
done
# Backup từ Prisma Postgres chứa CREATE EXTENSION prisma_postgres (không có
# trong postgres:17-alpine); bỏ dòng extension khi diễn tập restore schema/data.
if ! gzip -dc "$LATEST" | grep -v "prisma_postgres" | \
  docker exec -i mm-restore-drill psql -U drill -d drill -v ON_ERROR_STOP=1 >/tmp/mm-restore-drill.out 2>&1; then
  echo "$(date -Is) restore-drill FAILED: psql error $(tail -1 /tmp/mm-restore-drill.out)" >> "$LOG"
  rm -f /tmp/mm-restore-drill.out
  exit 1
fi
STATS=$(docker exec mm-restore-drill psql -U drill -d drill -Atc "SELECT 'tables=' || count(*) FROM information_schema.tables WHERE table_schema='public'; SELECT 'users=' || count(*) FROM \"User\"; SELECT 'products=' || count(*) FROM \"Product\"; SELECT 'orders=' || count(*) FROM \"Order\";")
echo "$(date -Is) restore-drill OK $LATEST $(echo $STATS | tr '\n' ' ')" >> "$LOG"
rm -f /tmp/mm-restore-drill.out
