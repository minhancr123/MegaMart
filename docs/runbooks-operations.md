# MegaMart — Runbook vận hành, đối soát, bảo mật & UAT

Tài liệu này bổ sung cho `DEPLOY.md` và `docs/business-integrity-fixes.md`, mô tả
cách vận hành các quy trình mới: đổi hàng, hoàn tiền theo dòng hàng, COD nhiều
kiện, hủy kiện sau khi carrier lấy hàng, hóa đơn điện tử, MoMo QR, cấu hình
kênh hoàn tiền runtime, backup/restore và UAT sandbox.

## 1. Kiểm tra nhanh production

```bash
curl -fsS https://megamart24.tech/api/health/ready
curl -fsS https://megamart24.tech/api/health/metrics
# Chứng chỉ HTTPS còn hạn bao lâu:
echo | openssl s_client -connect megamart24.tech:443 -servername megamart24.tech 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

- `/api/health/ready`: kiểm tra kết nối DB (`SELECT 1`).
- `/api/health/metrics`: trạng thái, uptime, bộ nhớ, độ trễ DB, version image.
- Nếu trình duyệt báo **Not secure**: kiểm tra ngày hết hạn cert ở lệnh trên.
  SSH EC2 và chạy:
  ```bash
  sudo certbot renew --force-renewal --webroot -w /var/www/certbot
  cd ~/megamart && docker compose -f docker-compose.prod.yml exec -T nginx nginx -s reload
  sudo systemctl status certbot.timer
  ```
  Deploy workflow đã tự cài certbot, tạo hook reload nginx và gọi `certbot renew`
  mỗi lần deploy. Kiểm tra định kỳ: `sudo certbot renew --dry-run`.

## 2. Backup & diễn tập restore

Script: `infra/backup-restore.sh`

```bash
# Backup hằng ngày (cron gợi ý: 02:00)
DATABASE_URL="postgresql://..." ./infra/backup-restore.sh backup /var/backups/megamart-$(date +%F).sql.gz

# Diễn tập restore vào DB tạm (KHÔNG restore trực tiếp vào DB production)
DRILL_DATABASE_URL="postgresql://user:pass@host:5432/megamart_drill" \
DATABASE_URL="postgresql://..." ./infra/backup-restore.sh drill

# Restore có kiểm soát (đặt ALLOW_RESTORE=true, script từ chối DB có chữ production)
ALLOW_RESTORE=true TARGET_DATABASE_URL="postgresql://.../megamart_staging" \
  ./infra/backup-restore.sh restore /var/backups/megamart-YYYY-MM-DD.sql.gz
```

Sau restore kiểm tra: `Order`, `OrderItem`, `Payment`, `PaymentSettlement`,
`ExchangeRequest`, `RefundRequest`, `CodRemittance` và chạy smoke test đọc sản
phẩm/đơn. Lưu backup ra ngoài EC2 (S3) và thử restore mỗi quý.

### 2.1 Scripts đang chạy trên EC2 production (đã cài)
- `~/megamart/backup.sh` (nguồn: `infra/ec2-backup.sh`): `pg_dump` bằng `postgres:17-alpine`
  (Prisma Postgres chạy PostgreSQL 17 — dùng `postgres:16-alpine` sẽ lỗi version mismatch và
  tạo file gzip rỗng), kiểm tra dump có marker `PostgreSQL database dump`, giữ 14 ngày.
  Cron: `0 2 * * *`.
- `~/megamart/restore_drill.sh` (nguồn: `infra/ec2-restore-drill.sh`): dựng Postgres 17 tạm,
  restore bản backup mới nhất (bỏ dòng `CREATE EXTENSION prisma_postgres` khi drill trên
  Postgres thường) và đếm bảng/User/Product/Order. Cron: `0 3 1 * *`.
- `~/megamart/monitor.sh` (nguồn: `infra/ec2-monitor.sh`): mỗi 5 phút kiểm tra `/api/health/ready`,
  hạn cert (<14 ngày), dung lượng đĩa (>85%), container, backup <26h; gửi email cảnh báo qua
  SMTP trong `server/.env.prod` (chống spam bằng state file).
- Lưu ý: backup Prisma Postgres không restore trực tiếp bằng `psql` vào Postgres thường vì thiếu
  extension `prisma_postgres`; khi restore thật dùng Prisma Postgres/đích có extension đó, hoặc
  bỏ qua dòng extension khi diễn tập schema/data.

## 3. Đối soát kế toán

### 3.1 COD theo kiện và COD carrier trả gộp
- Mỗi kiện (`OrderShipment`) có `codAmount` / `codSettledAmount`. Đơn giao xong
  (DELIVERED/POD) mới được đối soát COD của kiện.
- Carrier trả gộp nhiều kiện/nhiều đơn: vào **Admin → Đối soát giao dịch** hoặc
  gọi `POST /api/payment/cod-remittances` với `{ reference, amount, shipmentIds? }`.
  Hệ thống phân bổ FIFO vào các kiện đã giao còn COD, ghi
  `PaymentSettlement` + `CodRemittanceAllocation`; cùng `reference` gọi lại là
  idempotent, khác số tiền bị từ chối.
- Đối soát từng kiện: `POST /api/payment/order/:orderId/shipments/:shipmentId/settle-cod`
  hoặc form trên chi tiết đơn.
- Kiểm tra: tổng `Payment.settledAmount` = tổng `codSettledAmount` các kiện =
  tổng chứng từ `CodRemittance`/`PaymentSettlement`.

### 3.2 Hoàn tiền
- Hoàn theo dòng hàng: `POST /api/orders/:id/refund-requests` với
  `items: [{ orderItemId, quantity }]`; giá trị hoàn = giá bán − giảm giá phân
  bổ + thuế của dòng, chặn vượt số lượng còn lại (trừ hàng đã trả/đổi, hoàn
  đang xử lý).
- Kênh hoàn tiền: **Admin → Kênh hoàn tiền** bật/tắt runtime (lưu Settings,
  không cần restart, không lưu secret). Kênh tắt sẽ tự fallback hoàn thủ công.
  Chỉ bật SEPAY/VNPAY/MOMO sau khi UAT sandbox thành công và đủ credentials env.
- Hoàn toàn bộ đơn: giải phóng voucher (usedCount giảm) và thu hồi toàn bộ điểm;
  hoàn/trả một phần: thu hồi điểm theo tỷ lệ giá trị, voucher giữ nguyên.

### 3.3 Công nợ nhà cung cấp
- Trang chi tiết NCC có bộ lọc loại (PAYABLE/PAYMENT/RETURN), khoảng ngày, tìm
  chứng từ, phân trang và nút **Xuất CSV** (`GET /api/inventory/suppliers/:id/payables/export`).

## 4. Nghiệp vụ đổi hàng, trả hàng, bảo hành

### 4.1 Đổi hàng hai chiều
Trạng thái: `REQUESTED → APPROVED → RECEIVED → SHIPPED → COMPLETED` (hoặc
`REJECTED/CANCELED`).
1. Khách (hoặc admin) tạo yêu cầu trên đơn DELIVERED/COMPLETED, chọn sản phẩm
   đổi trả & sản phẩm thay thế. Hệ thống chặn đổi vượt số lượng còn lại (trừ
   hàng đã trả/hoàn/đổi khác).
2. Admin duyệt → tạo **đơn thay thế** liên kết (`ExchangeRequest.replacementOrderId`,
   đơn thay thế có `shippingMetadata.exchangeCode/originalOrderId`), giữ tồn kho
   dự phòng, tổng tiền 0, thanh toán `OTHER` PAID.
3. Admin nhận hàng cũ theo phân bổ kho (`POST /api/orders/exchanges/:id/receive`)
   → nhập kho theo QC (`SELLABLE`/`DAMAGED`), thu hồi điểm tỷ lệ, chuyển
   `RECEIVED`.
4. Đơn thay thế đi qua SHIPPING → DELIVERED/COMPLETED sẽ tự cập nhật đổi hàng
   sang `SHIPPED` → `COMPLETED`. Xem hai chiều tại cả đơn gốc và đơn thay thế
   (`GET /api/orders/:id/exchanges`).
- Nếu hàng thay thế đắt hơn: thu phần chênh bằng quy trình bán bổ sung/hoàn tiền
  hiện có trước khi đóng phiếu; nếu rẻ hơn: tạo yêu cầu hoàn theo dòng hàng.

### 4.2 Hủy một phần đơn
- Trước khi giao: hủy kiện (không phải kiện cuối) giải phóng tồn giữ, tính lại
  tiền/thuế/phí ship, xử lý voucher/điểm/hoàn phần vượt.
- Sau khi carrier lấy hàng (đơn SHIPPING): hủy kiện gọi GHN hủy vận đơn, nhập
  lại kho phần kiện bị hủy (tạo StockReturnReceipt), tính lại tổng tiền & COD
  còn phải thu, tạo yêu cầu hoàn phần đã thanh toán vượt nếu có.
- Không hủy kiện cuối cùng bằng chức năng này; hủy cả đơn dùng quy trình hủy đơn
  trước khi giao hoặc trả toàn bộ sau giao.

### 4.3 Trả hàng & bảo hành
- Nhận trả theo phân bổ kho (`POST /api/orders/:id/stock-allocations/:allocationId/...`,
  `receiveReturn`): QC `SELLABLE` nhập lại kho/ lô/ serial; `DAMAGED` ghi nhận
  hàng lỗi không nhập tồn bán.
- Bảo hành: tra cứu serial tại **Admin → Bảo hành serial** hoặc
  `GET /api/orders/serial/:serial`; serial SOLD có `soldAt/warrantyUntil` theo
  `warrantyMonths` của variant.
- Chính sách đề xuất: đổi/trả trong 7 ngày với lỗi kỹ thuật (cần ảnh POD/QC),
  bảo hành theo tháng cấu hình trên sản phẩm, hàng nguyên seal đổi trong 30 ngày.

## 5. Hóa đơn điện tử
- `POST /api/orders/:id/einvoice/issue` (admin) phát hành; `GET /api/orders/:id/einvoice`
  trả chứng từ + kết quả xác minh chữ ký.
- Provider mặc định `LOCAL`: ký HMAC-SHA256 toàn vẹn payload nội bộ (không phải
  chữ ký số hợp pháp với cơ quan thuế). Cấu hình `Settings.eInvoiceProvider=HTTP`
  + `EINVOICE_API_URL`, `EINVOICE_API_KEY`, `EINVOICE_SIGNING_SECRET` để nối nhà
  cung cấp HĐĐT thật. Cần UAT với nhà cung cấp trước khi dùng chính thức.

## 6. Bảo mật, RBAC & giám sát
- Guards: `JwtAuthGuard` + `RolesGuard`/`AdminGuard`; các route admin mới
  (phân công/đổi hàng, duyệt đổi hàng, nhận hàng đổi, COD remittance, refund
  channels, phát hành HĐĐT, công nợ NCC, export CSV) đều yêu cầu ADMIN.
- Shipper chỉ truy cập đơn được phân công (`assertOrderAccess`), upload POD tối
  đa 5 ảnh, kiểm tra MIME/kích thước (≤8MB ảnh local).
- Webhook: SePay bắt buộc HMAC raw body + timestamp hoặc API key; VNPay/MoMo kiểm
  tra chữ ký; GHN xác thực token; payload test bị từ chối ở webhook tiền.
- Secrets chỉ nằm trong `server/.env.prod` (chmod 600) / biến môi trường; không
  lưu/ hiển thị trên UI. Refund channel runtime chỉ lưu bật/tắt, không lưu secret.
- HTTPS: certbot timer + deploy hook reload nginx; kiểm tra cert bằng lệnh mục 1.
- Monitoring: healthcheck `/api/health/ready` trong Docker & CD; `/api/health/metrics`
  cho uptime/RAM/DB latency (gắn CloudWatch/uptime monitor); log JSON từ Docker;
  cảnh báo lỗi 5xx, webhook inbox `FAILED` (`GET /api/webhook-inbox/failures`),
  đơn tồn > 24h, cert còn <14 ngày.
- Trước go-live: chạy security checklist (OWASP top 10, rate limit, CORS domain,
  JWT secret mới, không commit `.env`, rà soát quyền admin, backup đã diễn tập).

## 7. UAT sandbox đối tác
Chạy `cd server && npm run verify:sandbox` để kiểm tra env (không in secret).

### SePay
- Test mode: tạo token trong **Test mode**, đặt
  `SEPAY_API_BASE_URL=https://userapi-sandbox.sepay.vn` (token sandbox không
  gọi được production). Webhook URL: `https://megamart24.tech/api/payment/webhook`
  (phải là HTTPS hợp lệ), cấu hình `SEPAY_WEBHOOK_SECRET` (HMAC) hoặc
  `SEPAY_API_KEY`, `SEPAY_ACCOUNT_NUMBER` đúng tài khoản nhận.
- Mô phỏng giao dịch trong SePay Test mode với nội dung chứa mã đơn `ORD...`;
  kiểm tra Payment PAID, PaymentReceipt APPLIED, đơn chuyển trạng thái.
- Refund sandbox: `SEPAY_API_TOKEN`, `SEPAY_BANK_ACCOUNT_ID`, bật runtime trên
  Admin → Kênh hoàn tiền, tạo refund cho đơn BANK_TRANSFER đã PAID, đối soát
  trạng thái `EXECUTED/COMPLETED` hoặc fallback MANUAL nếu lỗi.
- Gọi thử API: `node scripts/verify-sandbox.cjs --sepay-call`.

### VNPay / MoMo
- VNPay: `VNPAY_URL` sandbox, `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET`,
  `VNPAY_RETURN_URL`, `VNPAY_REFUND_ENABLED=false` cho tới khi UAT xong.
- MoMo QR: `MOMO_PARTNER_CODE`, `MOMO_ACCESS_KEY`, `MOMO_SECRET_KEY`,
  `MOMO_CREATE_URL` (sandbox `https://test-payment.momo.vn/v2/gateway/api/create`),
  `MOMO_RETURN_URL`, `MOMO_IPN_URL=https://megamart24.tech/api/payment/momo-ipn`.
  Đặt `MOMO_MOCK=true` chỉ cho demo/local; production dùng credentials thật.
- Mọi giao dịch tiền thật cần UAT có kiểm soát và đối soát sao kê.

### GHN
- `GHN_BASE_URL=https://dev-online-gateway.ghn.vn` (sandbox) hoặc production,
  `GHN_TOKEN`, `GHN_SHOP_ID`, mã quận/kho theo từng warehouse, khối lượng/kích
  thước variant. Kiểm tra tạo vận đơn, in nhãn, webhook trạng thái, hủy vận đơn.

## 7.1 Backfill cân nặng/kích thước variant
Script `server/scripts/backfill-shipping-dims.cjs` gán mặc định `weightGrams/lengthCm/widthCm/heightCm` theo danh mục cho variant còn thiếu (chỉ điền field null/0, không ghi đè dữ liệu đã có). Chạy dry-run trước khi apply:
```bash
docker exec -i megamart_server node - < server/scripts/backfill-shipping-dims.cjs            # dry-run
docker exec -i megamart_server node - --apply < server/scripts/backfill-shipping-dims.cjs    # ghi DB
```
Sau khi chạy kiểm tra lại `remainingMissing = 0` và thử báo cước vài danh mục (tivi, laptop, tủ lạnh...).
Với nhóm cồng kềnh, chạy tiếp `server/scripts/backfill-bulky-shipping.cjs` (dry-run trước rồi `--apply`): script đọc `specsTable` (Kích thước/Trọng lượng) đã crawl, nếu thiếu thì ước lượng theo dung tích lít / inch / HP-BTU / kg lồng giặt-sấy... Các SKU vượt 20kg hoặc cạnh >150cm sẽ đi luồng **báo giá vận chuyển thủ công** (admin duyệt phí) thay vì tự động báo cước GHN.

## 8. Kiểm thử tải & E2E
- Load test có ngưỡng (nhớ nâng `THROTTLE_SHORT_LIMIT`/`THROTTLE_MEDIUM_LIMIT`/`THROTTLE_LONG_LIMIT` trên server test để không bị 429 bởi giới hạn mặc định 15 req/s):
  `LOAD_BASE_URL=http://localhost:3001 LOAD_DURATION=30 LOAD_CONCURRENCY=20 LOAD_MAX_ERROR_RATE=0.01 LOAD_MAX_P95_MS=300 LOAD_SUMMARY_FILE=load.json npm run test:load`
- Browser E2E: `client/e2e/real-checkout.spec.ts` (COD), `client/e2e/admin-ops.spec.ts`
  (các trang admin mới: shipper, kênh hoàn tiền, đối soát COD gộp, báo giá).
  Chạy với stack thật và `E2E_REAL_STACK=1`.

## 9. Xử lý sự cố nhanh
| Sự cố | Kiểm tra | Xử lý |
|---|---|---|
| “Not secure” | cert hết hạn | `certbot renew --force-renewal` + reload nginx (mục 1) |
| 502 sau deploy | `docker compose ps`, log nginx/server | restart/reload nginx, kiểm tra healthcheck |
| Webhook tiền không vào | `GET /api/webhook-inbox/failures` | đối soát thủ công, kiểm tra secret/URL/HTTPS |
| Đơn kẹt trạng thái | chi tiết đơn + timeline | dùng đúng trạng thái hợp lệ; không sửa DB trực tiếp |
| COD không khớp | so tổng shipment codSettledAmount vs PaymentSettlement | tạo remittance/chứng từ điều chỉnh, không xóa settlement |
| Hoàn tiền treo PROCESSING | kiểm tra xử lý sau 5 phút | bấm tiếp tục/retry provider; fallback MANUAL có chứng từ |
