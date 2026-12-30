# Xử lý 12 vấn đề nghiệp vụ MegaMart

Bản sửa ngày 21/10/2026, dựa trên báo cáo `business-readiness-review-2026-10-21.md` tại commit gốc `8d665f15`. Tài liệu đánh giá ban đầu và kết quả probe cũ được giữ làm lịch sử, không phải kết luận về mã sau sửa.

## Những gì đã sửa

| Mã | Thay đổi | Kiểm chứng chính |
|---|---|---|
| F01 | Bỏ giá trị giảm khách gửi; tính từ voucher trên server, giới hạn freeship theo cước; khóa lượt voucher khi checkout. | Giả giảm toàn bộ đơn không tạo đơn 0đ; hai checkout tranh voucher còn một lượt chỉ một đơn hưởng. |
| F02 | Webhook SePay bắt buộc HMAC trên bytes gốc với timestamp hoặc API key được cấu hình; thiếu/sai thông tin bị chặn, không có nhánh bỏ qua cho request thử. Xác minh tài khoản nhận, chiều tiền, mã giao dịch. | Kiểm tra chữ ký raw JSON có khoảng trắng; request thiếu xác thực, payload sửa và request chưa cấu hình bị chặn. |
| F03 | Bảo vệ API giỏ, chủ giỏ khi checkout, chi tiết đơn theo mã, payment/COD/VNPay. Đọc quyền hiện tại từ DB thay vì chỉ tin role cũ trong JWT. Bảo vệ đọc hồ sơ/sửa avatar và bỏ việc trả danh sách người dùng ở API gốc. | Test truy cập chéo tài khoản; test HTTP thật cho các route và guard sau khi khởi tạo toàn AppModule. |
| F04 | Thêm phân bổ kho cho đơn; giữ/xả/xuất cập nhật cả tồn tổng và từng kho, tạo phiếu SALE, trừ lô FEFO và gắn serial ở lúc xuất. Chuyển kho chuyển cả lô/serial. Không cho sửa tồn tổng qua form sản phẩm hoặc tạo hàng tồn không có nghiệp vụ kho. | Đơn bán cập nhật hai sổ đúng một lần; kiểm tra lô, serial, phiếu xuất; chuyển kho giữ nguyên tồn tổng. |
| F05 | Không cộng tồn khi hoàn tiền hoặc lost/damage. Có nghiệp vụ nhận trả riêng với số thực nhận, kết quả QC, serial, mã chống lặp; hàng hỏng không trở lại tồn bán. Giữ HSD gốc và chặn bán lại hàng đã hết hạn. | Kiểm tra mất hàng, trả hàng bán được/hỏng, lặp yêu cầu nhận trả và HSD. |
| F06 | Phân bổ tiền hoàn theo payment, lưu `refundedAmount`; hỗ trợ nhiều lần hoàn một phần. Đơn hủy giữ CANCELED khi hoàn khoản đã thu. Có các bước PROCESSING → EXECUTED → COMPLETED, tiếp tục ghi sổ sau lỗi mà không chi lại. Hoàn thủ công cần chứng từ/ghi chú. | Hoàn một phần rồi hoàn phần còn lại; retry; hoàn đơn hủy; cố tình gây lỗi SQL sau khi ví đã được cộng rồi khôi phục. |
| F07 | Cộng/trừ ví khóa dòng ví; tạo ví bằng INSERT ON CONFLICT; khóa mã nghiệp vụ trước kiểm tra chống lặp và ghi số dư/lịch sử cùng transaction. | PostgreSQL thật: cộng/cộng, cộng/trừ và hai lần cùng mã hoàn không mất/trùng tiền. |
| F08 | Khóa/CAS trạng thái đơn, phiếu kho, hạn mức hoàn; khóa variant theo thứ tự; khóa giỏ và kiểm tra snapshot; bắt buộc khóa checkout chống lặp. Không giải phóng giữ hàng của đơn bằng phiếu RELEASE thủ công. | Double checkout cùng khóa, tranh món cuối, double SHIPPING, double duyệt phiếu và tranh hạn mức hoàn. |
| F09 | Receipt riêng với khóa provider + mã giao dịch; khớp mã đơn chính xác, đúng khoản phải thu và số tiền. Callback thất bại không hạ khoản đã PAID. Tiền đến sau hủy được ghi nhận để đối soát, không dựng lại đơn. Đổi phương thức chỉ sửa khoản chưa thu, giữ nguyên phần ví đã trả. | Giao dịch ra/sai tài khoản/sai mã/thiếu tiền; callback trùng/đến muộn; đơn hủy và thanh toán kết hợp ví. |
| F10 | Inbox DB được commit trước ACK; worker có lease, retry/backoff và hàng lỗi, có API/UI chạy lại. GHN không bỏ qua áp dụng trạng thái chỉ vì timeline event đã tồn tại; lỗi được trả về worker. | Lỗi handler, lease hết hạn; gây lỗi SQL khi giao hàng rồi replay cùng GHN event thành công. |
| F11 | Không fallback cước client. Cước và vận đơn dùng khối lượng/kích thước đóng gói đo thực, kho/cửa hàng GHN đã cấu hình. Cước thay đổi yêu cầu cập nhật lại. Hàng nặng/cồng kềnh không bị ép về gói 20kg giả. | GHN timeout không tạo đơn; thiếu kích thước hoặc vượt phạm vi tự động bị chặn. |
| F12 | Báo cáo tách giá trị đơn, giá trị đã giao, tiền thu từ khách, tiền đã đối soát nhận, tiền hoàn, COD đang giữ và nghĩa vụ hoàn của đơn hủy. Thêm sổ đối soát COD theo từng chứng từ, chống trùng và vượt số còn phải nhận. | Ví + COD chưa thu, COD giao nhưng chưa chuyển về, hai đợt chuyển COD, đơn hủy còn phải hoàn. |

## Bổ sung rà soát P0 (25/12/2026)

- Chặn các API chưa xác thực: tạo voucher (`POST /vouchers`), toàn bộ API ảnh admin (`/admin/images`, `/admin/cloud-images`), review (lấy `userId` từ JWT, không trả email người đánh giá), wishlist/compare (lấy `userId` từ JWT); gỡ các endpoint stub `/auth/:id` và `POST/GET /auth`.
- Điểm loyalty chỉ cộng khi đơn `DELIVERED/COMPLETED`; hủy đơn hoặc hoàn tiền toàn bộ sẽ thu hồi điểm đã cộng (idempotent, không để số dư âm), chặn farm điểm bằng đơn ví rồi hủy.
- Client xóa khóa idempotency checkout sau khi đặt thành công (tránh mua lại cùng nội dung bị trả về đơn cũ); form hoàn tiền/nhận trả của admin tạo khóa mới sau mỗi lần thành công.
- Tạo vận đơn GHN báo lại cước đúng kho xuất và kích thước kiện trước khi tạo đơn, không nuốt lỗi thành phí 0; gỡ UI hoàn tiền cũ trong `GhnShipmentCard`, chỉ dùng màn hình tài chính đã có ô chứng từ.
- Chuyển Prisma CLI vào dependencies production (pin 6.19.3 khớp `@prisma/client`); deploy backup DB trước khi chạy migrate và fail nếu backup lỗi/rỗng.
- Đã chạy lại: 24 bộ unit test (57 test), 32 test tích hợp PostgreSQL/HTTP (gồm test hồi quy P0 mới), `tsc --noEmit` server và client đều đạt.

## Bổ sung rà soát P1 (25/12/2026)

- Gia cố xác minh callback VNPay: từ chối tham số dạng mảng/object và dùng chung một hàm tạo chuỗi ký cho tạo URL và callback; thêm test giá trị có ký tự đặc biệt.
- `JwtAuthGuard` cache ngắn 10 giây (tối đa 1000 user) để giảm query DB mỗi request; quyền bị thu hồi có hiệu lực trong tối đa 10 giây.
- Webhook inbox tự dọn các bản ghi `COMPLETED` cũ hơn 30 ngày, giữ lại `FAILED` để admin đối soát.
- Tạo vận đơn GHN có bù trừ: nếu GHN đã nhận đơn nhưng lưu mã vận đơn vào DB lỗi thì tự hủy đơn GHN best-effort để tránh tạo trùng khi retry.
- `selectWarehouse` chỉ tải tồn kho của các variant trong giỏ thay vì toàn bộ kho.
- Dọn dependency chết (`quill`, `react-quill`, `install`), xóa component/wrapper cũ; CI và Docker client dùng `npm ci --legacy-peer-deps`; bỏ log debug nhạy cảm (req.body đăng nhập, response axios, log đơn/thanh toán).
- Đã chạy lại: 24 bộ unit test (57 test), 34 test tích hợp PostgreSQL/HTTP, `tsc --noEmit` server và client đều đạt.

## Bổ sung nghiệp vụ & chất lượng (28/12/2026)

- **Flash Sale vào giỏ/checkout**: giá Flash Sale đang hiệu lực được áp vào giỏ, báo cước và tạo đơn; quota `FlashSaleItem.quantity` được giữ nguyên tử khi checkout (tranh suất cuối chỉ 1 đơn thắng, đơn còn lại nhận 409) và hoàn lại khi hủy/thất bại trước xuất kho. Lưu `flashSaleItemId` trên dòng đơn.
- **Thuế theo mặt hàng + phân bổ giảm giá + chứng từ**: thêm `Product.taxRate` (%); giảm giá sản phẩm được phân bổ theo tỷ lệ (largest remainder) trước khi tính VAT từng dòng, VAT làm tròn từng dòng; lưu `taxRate/taxAmount/discountAllocated` trên `OrderItem`; `GET /api/orders/:id/invoice` xuất chứng từ/hóa đơn nội bộ có số hóa đơn, bên bán/mua, breakdown từng dòng và tổng hợp. VAT giảm giá tính trên giá sau giảm (ví dụ đơn 100k giảm 10k VAT 10% cũ 130k → mới 129k). Lưu ý vẫn cần cấu hình nhà cung cấp hóa đơn điện tử bên ngoài để đáp ứng pháp lý.
- **Loyalty nâng cao**: hoàn tiền một phần thu hồi điểm theo tỷ lệ đã hoàn; thêm `LoyaltyPointLot` (FIFO theo hạn dùng) và cron hết hạn điểm (`LOYALTY_POINTS_EXPIRY_DAYS`, mặc định 365 ngày); đổi quà/trừ điểm tiêu thụ lot FIFO.
- **PO / nhà cung cấp**: `PurchaseOrder.overReceiptTolerancePercent` (mặc định 0) chặn nhận vượt; thêm loại phiếu `PURCHASE_RETURN` trả hàng NCC; sổ công nợ `SupplierPayable` ghi nhận nhập kho có giá trị, trả NCC và thanh toán NCC; API `GET /inventory/suppliers/:id/payables`, `POST /inventory/suppliers/:id/payables/payments`.
- **Serial / bảo hành**: `Variant.serialRequired`, `Variant.warrantyMonths`; xuất kho bắt buộc đủ serial nếu biến thể yêu cầu; serial bán ra lưu `soldAt`/`warrantyUntil`; API `GET /api/orders/serial/:serial` tra cứu bảo hành (chủ đơn hoặc admin).
- **Hoàn tiền cổng**: thêm `VnpayRefundProvider` và `MomoRefundProvider`, mặc định tắt (`VNPAY_REFUND_ENABLED=false`, `MOMO_REFUND_ENABLED=false`), có fallback thủ công khi tắt/thiếu chứng từ; bật sẽ dùng API hoàn theo hợp đồng có kiểm thử mock, cần xác minh sandbox trước khi bật thật. SePay vẫn cần sandbox thật để chạy giao dịch ngân hàng.
- **Chất lượng**: thêm `client/e2e/real-checkout.spec.ts` (Playwright Chromium chạy thật UI đăng nhập → thêm giỏ → thanh toán COD → trang đơn), đã chạy pass 1/1; thêm `server/test/load-test.cjs` (`npm run test:load`) cho catalog/search/health/chatbot, chạy thử 150 RPS, 0 lỗi, p95 ~10ms khi nâng throttle; mặc định rate limit vẫn 15 req/s và giờ cấu hình được qua env `THROTTLE_*`, đồng thời bật `trust proxy` để lấy IP thật sau nginx.
- **Kiểm thử**: 24 bộ unit (57 test), 41 test tích hợp PostgreSQL/HTTP đạt; `tsc --noEmit` server/client đạt; client production build đạt trước đó.

## Bổ sung đa kho, báo giá thủ công & UI (28/12/2026)

- **Đa kho / nhiều kiện / nhiều vận đơn**: thêm `OrderShipment` (mỗi kho một kiện, có parcel/items/fee/shippingOrderCode/status riêng). Checkout tự phân bổ tồn khả dụng theo nhiều kho (greedy theo mã kho), tính cước từng kiện theo đúng kho xuất và cộng tổng phí; xuất kho trừ đúng từng kho; tạo/in/hủy nhiều vận đơn GHN, chia COD theo giá trị kiện, webhook cập nhật trạng thái từng kiện; chỉ chuyển DELIVERED khi mọi kiện đã giao.
- **Báo giá hàng nặng/cồng kềnh**: thêm `ManualShippingQuote` + API khách gửi yêu cầu (`POST /shipping/quote-requests`), xem mới nhất (`GET /shipping/quote-requests/latest`), admin duyệt/từ chối kèm phí (`GET /shipping/quote-requests`, `POST /shipping/quote-requests/:id/review`); checkout hiển thị nút gửi yêu cầu, tự áp dụng báo giá đã duyệt và truyền `shippingQuoteId`; đơn dùng báo giá thủ công không tự tạo vận đơn GHN.
- **UI admin**: form sản phẩm có ô `taxRate`, `warrantyMonths`, `serialRequired`; form tạo PO có `overReceiptTolerancePercent` và hiển thị ở chi tiết PO; trang Đối soát có thêm khu duyệt yêu cầu báo giá vận chuyển thủ công; chi tiết đơn admin hiển thị danh sách kiện/kho/vận đơn.
- **Kiểm thử**: 43 test tích hợp PostgreSQL/HTTP đạt (gồm multi-warehouse split + manual quote); client typecheck + production build đạt.

## Bổ sung UI vận hành & nghiệp vụ biên (29/12/2026)

- **UI vận hành**:
  - Trang **Công nợ NCC** tại `/admin/inventory/suppliers/[id]/payables` (xem số dư, sổ chứng từ, ghi nhận thanh toán) + nút truy cập từ danh sách NCC.
  - Trang **Tra cứu bảo hành serial** tại `/admin/warranty`.
  - Nút **In hóa đơn / Tải JSON** dùng `GET /orders/:id/invoice` ở chi tiết đơn admin và trang đơn của khách.
  - Trang **Kênh hoàn tiền** tại `/admin/refund-channels` hiển thị trạng thái bật/đủ cấu hình của WALLET/SePay/VNPAY/MoMo/MANUAL (env + restart; không lộ secret).
  - Trang **Báo giá vận chuyển** riêng tại `/admin/shipping-quotes` với tab trạng thái, duyệt kèm phí/ghi chú, từ chối.
  - Chi tiết đơn admin hiển thị kiện/kho/vận đơn, COD từng kiện, nút hủy kiện (khi còn kiện khác), nhận trả theo kiện/kho.
- **Nghiệp vụ biên**:
  - Hủy một phần kiện của đơn nhiều kho (`POST /orders/:id/shipments/:shipmentId/cancel`): xả tồn giữ đúng kho, giảm số lượng dòng hàng, hoàn quota Flash Sale, tính lại subtotal/VAT/giảm giá/phí ship/tổng đơn, cập nhật khoản thanh toán chờ thu và tự tạo yêu cầu hoàn phần đã thu vượt nếu có.
  - COD theo từng kiện: lưu `codAmount/codSettledAmount` trên `OrderShipment`, API `POST /payment/order/:orderId/shipments/:shipmentId/settle-cod`, UI đối soát COD riêng từng kiện.
  - Nhận trả theo kiện/kho đã hỗ trợ chọn allocation; bổ sung trừ điểm loyalty theo giá trị hàng trả/hoàn (không vượt số đã cộng) và hoàn voucher khi đơn được hoàn toàn bộ.
  - Đổi hàng hiện thực hiện qua quy trình trả hàng + tạo đơn mới; chưa có liên kết đổi hàng tự động hai chiều.
- **Kiểm thử**: 44 test tích hợp PostgreSQL/HTTP đạt; client typecheck + production build đạt.

## Giao diện vận hành

- **Admin → Đơn hàng → Chi tiết:** xem tiền đã hoàn/đã đối soát, tạo và duyệt hoàn một phần, ghi chứng từ hoàn thủ công, tiếp tục ghi sổ yêu cầu EXECUTED, nhận hàng trả sau QC, phân bổ kho cho đơn cũ chưa xuất.
- **Admin → Đối soát giao dịch:** xem giao dịch chưa khớp/sai tiền/đến sau hủy, ghi kết quả đối soát; xem thông báo xử lý thất bại và yêu cầu chạy lại. Đánh dấu đã đối soát không tự nhận thêm tiền cho đơn.
- **Admin → Kho hàng → Kho:** điền mã quận và mã cửa hàng GHN tương ứng đúng địa chỉ kho xuất.
- **Admin → Sản phẩm → Biến thể:** điền khối lượng đóng gói (gram), dài/rộng/cao (cm). Tồn tổng chỉ đọc; nhập/xuất/điều chỉnh qua Kho.

## Mô hình vận chuyển hiện áp dụng

Một đơn tự động được phân bổ cho **một kho đủ toàn bộ hàng** và một kiện xếp chồng theo thông số đóng gói. Tổng khối lượng từ 20kg hoặc một chiều trên 150cm chuyển sang quy trình báo giá riêng; hệ thống chặn checkout tự động thay vì báo cước giả. Giỏ cần nhiều kho phải tách đơn hoặc điều chuyển trước. Đây là phạm vi được hỗ trợ rõ ràng, chưa phải bộ tối ưu đóng nhiều kiện/hàng điện máy cồng kềnh.

Cơ chế GHN đồng bộ trạng thái đơn vẫn theo lựa chọn `GHN_WEBHOOK_STATUS_SYNC`; phải chốt mô hình giao GHN hay shipper nội bộ trước UAT. Không tự thay đổi lựa chọn vận hành này.

## Đối soát SePay

API nhận webhook và API hoàn v2 dùng thông tin xác thực khác nhau:

- `SEPAY_WEBHOOK_SECRET`: HMAC, dùng raw body và thời gian trong khoảng 5 phút. Khi đặt biến này, request chỉ có API key sẽ bị từ chối.
- `SEPAY_API_KEY`: chỉ dùng cho webhook khi không cấu hình HMAC.
- `SEPAY_ACCOUNT_NUMBER`: số tài khoản nhận phải khớp chính xác payload.
- `SEPAY_API_TOKEN` và `SEPAY_BANK_ACCOUNT_ID`: Bearer token và UUID tài khoản cho API hoàn v2. Giữ `SEPAY_REFUND_ENABLED=false` nếu chưa sẵn sàng.

Lệnh hoàn gửi `refund_amount` với khóa đã lưu; chỉ kết quả `succeeded` mới sang ghi sổ. `pending`, lỗi mạng hoặc kết quả không chắc chắn giữ PROCESSING và cùng khóa, không tự đổi sang chuyển tay. Khi có `refund_id`, lần tiếp tục tra cứu chi tiết. Kênh chưa bật/hỗ trợ sẽ yêu cầu hoàn thủ công trước khi phát sinh lệnh; yêu cầu đã có khả năng gửi ra ngoài không tự đổi kênh khi cấu hình thay đổi.

Hợp đồng tích hợp đối chiếu theo tài liệu chính thức: [xác thực webhook](https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc), [hoàn theo giao dịch](https://developer.sepay.vn/vi/sepay-api/v2/hoan-tien/hoan-tien-giao-dich), [chi tiết hoàn](https://developer.sepay.vn/vi/sepay-api/v2/hoan-tien/chi-tiet), [chống trùng và đối soát](https://developer.sepay.vn/vi/sepay-api/v2/hoan-tien/chong-trung-va-doi-soat). Đã kiểm tra hợp đồng bằng phản hồi giả lập; chưa gửi lệnh ngân hàng thật hoặc sandbox của tài khoản doanh nghiệp.

## Migration và dữ liệu cũ

Có **4 migration mới**, đều thêm cấu trúc; không reset hoặc xóa dữ liệu kinh doanh. Migration đối chiếu schema bổ sung các bảng/cột CRM, campaign và địa chỉ đã tồn tại trong mã nhưng bị thiếu trong `0_init`. Migration này kiểm tra tồn tại khi bổ sung để hỗ trợ môi trường đã từng đồng bộ schema bằng `db push`.

Thứ tự đưa lên staging:

1. Sao lưu và phục hồi thành một bản DB staging riêng. Dừng ghi checkout, kho và tiền trong cửa sổ chuyển phiên bản; không chạy bản cũ và mới ghi đồng thời vào cùng DB.
2. Với lịch sử Prisma đã được baseline đúng, chạy từ `server/`: `npx prisma migrate deploy`, rồi `npx prisma generate`. Môi trường cũ chưa baseline phải được đối chiếu migration history trước; không dùng reset hoặc db push để bỏ qua.
3. Chạy `npm run check:business` với `DATABASE_URL` của staging. Đây là kiểm tra **chỉ đọc**, trả danh sách tồn lệch, giữ hàng chưa phân bổ, thiếu thông số kiện/kho và yêu cầu hoàn cũ thiếu phân bổ payment.
4. Đối chiếu số thực kiểm kê theo từng kho, tổng tồn, lô/serial và giữ hàng của đơn. Không tự tạo kho hoặc suy ra tồn vật lý từ số tổng. Số liệu cũ lệch cần người phụ trách kho xác nhận và lập kế hoạch điều chỉnh có ghi nhận trước khi mở bán.
5. Đơn chưa xuất từ phiên bản cũ cần được phân bổ đúng kho trên trang chi tiết; thao tác này giữ tổng reservation cũ, không giữ tổng lần hai. Nếu số giữ cũ không đủ, hệ thống chặn phân bổ/hủy để tránh lấy phần giữ của đơn khác; phải đối soát trước. Đơn đã xuất/đã hoàn sai trong lịch sử cần đối soát riêng, không tự suy ra nguồn kho hoặc số tiền thực hoàn. Yêu cầu hoàn cũ thiếu `RefundAllocation` bị chặn trước khi chi tiền; cần xác minh giao dịch gốc và bổ sung phân bổ được duyệt.
6. Điền mã quận/shop GHN và thông số đóng gói thực. Migration không bịa các giá trị này. Tiền COD cũ không được tự coi là đã chuyển về; kế toán phải đối soát bằng chứng từ.
7. Chạy UAT thanh toán, vận chuyển và hoàn với tài khoản sandbox của doanh nghiệp, kiểm tra backup/restore và thông báo lỗi, rồi mới mở pilot.

Các CHECK constraint trên tồn và tiền dùng NOT VALID để bảo toàn dòng lịch sử cần đối soát, đồng thời chặn ghi mới vi phạm. Sau khi sửa dữ liệu cũ, DBA nên VALIDATE các constraint `Variant_stock_nonnegative`, `WarehouseInventory_stock_nonnegative`, `Wallet_balance_nonnegative`, `Payment_amount_bounds`. Thay đổi không thể tự sửa các khoản tiền đã chuyển sai trong quá khứ.

## Kiểm thử và phát hành

Từ `server/`:

```sh
npm ci
npx prisma generate
npm test -- --runInBand
npm run build
```

Cho bộ tích hợp, chuẩn bị PostgreSQL riêng tên **megamart_integrity_test**. Bộ test có TRUNCATE và chỉ chấp nhận đúng tên DB này; tuyệt đối dùng tài khoản/DB thử nghiệm riêng.

```sh
# Các biến dưới đây phải trỏ DB thử nghiệm riêng.
export DATABASE_URL='<disposable test PostgreSQL URL>'
export DIRECT_URL="$DATABASE_URL"
export TEST_DATABASE_URL="$DATABASE_URL"
npx prisma migrate deploy
npm run test:business
```

Frontend: từ `client/`, chạy `npm ci --legacy-peer-deps` rồi `npm run build`. CI nay chặn khi unit test hoặc bộ nghiệp vụ/PostgreSQL/HTTP thất bại; frontend cũng không bỏ qua lỗi TypeScript khi build. Readiness endpoint `/api/health/ready` kiểm tra DB, được dùng bởi healthcheck production.

Đã chạy thành công cục bộ:

- Toàn bộ 5 migration từ PostgreSQL 16 sạch; so cấu trúc DB với Prisma schema không còn migration chênh lệch.
- 24 bộ unit test, 57 test đạt.
- 30/30 kiểm thử hồi quy PostgreSQL/HTTP và hợp đồng SePay, không bỏ qua test; có kiểm tra phân bổ đơn cũ không giữ hàng lần hai và đơn sai dữ liệu không xả phần giữ của đơn khác. Bổ sung test P0/P1 (loyalty, cước GHN, VNPay special chars, purge inbox) — tổng 34 test đạt.
- Backend build và frontend production build có kiểm tra kiểu.

Chưa thực hiện deploy, migration production, gọi cổng thanh toán/GHN thật hoặc kiểm thử tải lớn. Các hạng mục khác trong đánh giá ban đầu (như hệ thống hóa đơn điện tử, nghiệp vụ flash sale và phân quyền nhân sự chi tiết) nằm ngoài 12 lỗi lần này; không coi bản sửa là chứng nhận hoàn tất mọi yêu cầu của một doanh nghiệp cụ thể.

Kết quả bàn giao: [business-integrity-verification.md](audit/business-integrity-verification.md).
