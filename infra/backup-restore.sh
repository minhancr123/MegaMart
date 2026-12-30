#!/usr/bin/env bash
# Sao lưu / phục hồi PostgreSQL MegaMart.
# Usage:
#   DATABASE_URL=postgresql://... ./infra/backup-restore.sh backup [outfile.sql.gz]
#   TARGET_DATABASE_URL=postgresql://... ./infra/backup-restore.sh restore <backup.sql.gz>
#   ./infra/backup-restore.sh drill   # backup rồi restore vào DB drill tạm (cần DATABASE_URL + DRILL_DATABASE_URL)
set -euo pipefail

cmd="${1:-}"
case "$cmd" in
  backup)
    : "${DATABASE_URL:?Cần DATABASE_URL}"
    out="${2:-backup-$(date +%Y%m%d-%H%M%S).sql.gz}"
    pg_dump --no-owner --no-privileges "$DATABASE_URL" | gzip > "$out"
    test -s "$out"
    echo "Backup OK: $out ($(du -h "$out" | cut -f1))"
    ;;
  restore)
    : "${TARGET_DATABASE_URL:?Cần TARGET_DATABASE_URL (DB đích)}"
    file="${2:?Cần đường dẫn file .sql.gz}"
    test -s "$file"
    if [ "${ALLOW_RESTORE:-}" != "true" ]; then
      echo "Từ chối restore: đặt ALLOW_RESTORE=true để xác nhận ghi đè DB đích." >&2
      exit 1
    fi
    case "$TARGET_DATABASE_URL" in
      *megamart_prod*|*production*) echo "Không restore trực tiếp vào DB production; hãy restore vào DB staging/drill." >&2; exit 1;;
    esac
    gzip -dc "$file" | psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1
    psql "$TARGET_DATABASE_URL" -Atc "SELECT 'orders=' || count(*) FROM \"Order\";"
    echo "Restore OK: $file"
    ;;
  drill)
    : "${DATABASE_URL:?Cần DATABASE_URL nguồn}"
    : "${DRILL_DATABASE_URL:?Cần DRILL_DATABASE_URL (DB tạm để diễn tập)}"
    tmp="$(mktemp -t megamart-drill-XXXX).sql.gz"
    trap 'rm -f "$tmp"' EXIT
    "$0" backup "$tmp"
    ALLOW_RESTORE=true TARGET_DATABASE_URL="$DRILL_DATABASE_URL" "$0" restore "$tmp"
    echo "DRILL OK — kiểm tra thêm số dòng OrderItem/Payment/User trên DB drill."
    ;;
  *)
    echo "Usage: $0 backup [file] | restore <file> | drill" >&2
    exit 1
    ;;
esac
