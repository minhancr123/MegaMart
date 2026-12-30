#!/usr/bin/env bash
set -euo pipefail
cd /home/ubuntu/megamart
mkdir -p logs
LOG=logs/monitor.log
STATE=logs/.monitor.state
SMTP_USER=$(grep -m1 '^SMTP_USER=' server/.env.prod | cut -d= -f2- | tr -d '"' | tr -d '\r')
send_alert() {
  python3 - "$SMTP_USER" "$1" "$2" <<'PY' || true
import sys, smtplib, email.message
to, subj, body = sys.argv[1:4]
env = {}
for line in open('/home/ubuntu/megamart/server/.env.prod'):
    if '=' in line and not line.strip().startswith('#'):
        k, v = line.strip().split('=', 1)
        env[k] = v.strip().strip('"').strip("'")
msg = email.message.EmailMessage()
msg['From'] = env.get('SMTP_FROM', env['SMTP_USER'])
msg['To'] = to
msg['Subject'] = subj
msg.set_content(body)
with smtplib.SMTP(env['SMTP_HOST'], int(env.get('SMTP_PORT', '587')), timeout=15) as s:
    s.starttls()
    s.login(env['SMTP_USER'], env['SMTP_PASS'])
    s.send_message(msg)
PY
}
alerts=()
if ! curl -fsS --max-time 10 https://megamart24.tech/api/health/ready | grep -q '"ready"'; then alerts+=("health check failed"); fi
end=$(echo | openssl s_client -connect megamart24.tech:443 -servername megamart24.tech 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2- || true)
if [ -z "$end" ]; then
  alerts+=("TLS check failed")
else
  exp=$(date -d "$end" +%s); now=$(date +%s); days=$(( (exp - now) / 86400 ))
  if [ "$days" -lt 14 ]; then alerts+=("TLS cert expires in ${days} days"); fi
fi
use=$(df / | awk 'NR==2{gsub(/%/,"",$5); print $5}')
if [ "$use" -gt 85 ]; then alerts+=("disk usage ${use}%"); fi
latest=$(ls -1t backups/backup-*.sql.gz 2>/dev/null | head -1 || true)
if [ -z "$latest" ] || [ $(( $(date +%s) - $(stat -c %Y "$latest") )) -gt 93600 ]; then
  alerts+=("backup older than 26h or missing")
fi
for c in megamart_server megamart_client megamart_nginx; do
  if ! docker ps --format '{{.Names}}' | grep -qx "$c"; then alerts+=("container $c not running"); fi
done
if [ "${#alerts[@]}" -gt 0 ]; then
  msg=$(printf '%s\n' "${alerts[@]}")
  echo "$(date -Is) ALERT: $msg" >> "$LOG"
  last=$(cat "$STATE" 2>/dev/null || true)
  if [ "$last" != "$msg" ]; then
    send_alert "[MegaMart] Cảnh báo production" "$msg"
    printf '%s\n' "$msg" > "$STATE"
  fi
else
  echo "$(date -Is) OK" >> "$LOG"
  rm -f "$STATE"
fi
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
