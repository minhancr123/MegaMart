# Đánh giá nghiệp vụ và khả năng triển khai MegaMart

**Cập nhật:** 12 vấn đề F01–F12 đã có bản sửa và kiểm thử tiếp theo; xem [bản sửa và hướng dẫn chuyển đổi](business-integrity-fixes.md). Nội dung dưới đây ghi nhận hiện trạng trước sửa tại commit gốc.

Ngày đánh giá: 21/10/2026. Mã nguồn tại commit `8d665f15`.

## Kết luận

**Chưa đủ điều kiện đưa vào vận hành thương mại với tiền và hàng thật.** Dự án có độ phủ chức năng rộng, có thể tiếp tục dùng để phát triển và thử nghiệm nội bộ. Tuy nhiên, các kiểm soát cốt lõi giữa đơn hàng, thanh toán, hoàn tiền và kho chưa kín; hiện tồn tại cả lỗi có thể bị lợi dụng và lỗi phát sinh khi thao tác đồng thời.

Đánh giá theo giả định đây là hệ thống bán lẻ của một doanh nghiệp, có nhiều kho, nhà cung cấp và giao hàng. Chưa có quy trình nội bộ/SOP và yêu cầu nghiệm thu của doanh nghiệp cụ thể, nên các điểm về mô hình vận hành cần được xác nhận trong UAT. Kết luận chưa sẵn sàng không phụ thuộc giả định này: các lỗi về số tiền, quyền truy cập và số dư đã đủ để chặn triển khai thật.

## Phạm vi và độ chắc chắn

- Đọc mã backend, các đường gọi checkout/frontend, Prisma schema, kiểm thử và cấu hình CI/CD, Docker, tài liệu triển khai.
- Không có lệnh `graft` và thư mục `graft/` trong checkout, nên đọc trực tiếp mã nguồn sau khi thử `graft map`.
- Chạy 5 kiểm tra logic sử dụng thân hàm thực tế; giả lập Prisma và dịch vụ ngoài. Kết quả lưu tại `docs/audit/readiness-probe-results.json`; mã kiểm tra tại `docs/audit/readiness-probes.cjs`.
- Chưa chạy ứng dụng đầy đủ, build, Jest, Playwright, PostgreSQL thật, cổng thanh toán hay GHN. Checkout chưa có `server/node_modules` và `client/node_modules`; đánh giá này không chứng nhận các bước đó đã qua.
- Rủi ro cạnh tranh giao dịch được suy ra từ các đường đọc/ghi và một phép giả lập thứ tự thực thi đối với ví; cần kiểm thử lại trên PostgreSQL staging để xác nhận ở mức tích hợp.
- Không truy cập hệ thống production, không sửa logic ứng dụng, không thực hiện thanh toán hoặc thay đổi dữ liệu kinh doanh.

## Những nền tảng đã có

- Có đầy đủ các phân hệ giao diện và API cho sản phẩm/biến thể, giỏ hàng, đặt hàng, thanh toán, vận chuyển, quản lý nhập kho/PO/QC/lô/serial, voucher, ví, loyalty và CRM.
- Có bảng chuyển trạng thái đơn và lịch sử; một số đường gọi đã kiểm tra chủ sở hữu và vai trò.
- Giữ hàng khi checkout dùng câu UPDATE có điều kiện trên `Variant.stock - reservedQuantity`, và tạo đơn/trừ ví/giữ hàng cùng transaction (`orders.service.ts:394–463`). Đây là nền tảng tốt để chống bán vượt tồn tổng.
- `cancelOrder` và trừ ví có kiểm tra trạng thái/số dư cũ trong điều kiện UPDATE, giúp phát hiện xung đột (`orders.service.ts:2470`, `wallet.service.ts:143`).
- Có Docker nhiều giai đoạn, tài khoản container không phải root, migration deploy, image theo SHA và tài liệu sao lưu/khôi phục. Chưa xác minh thực tế vận hành các cấu hình này.

## Các lỗi phải xử lý trước khi vận hành thật

P0: có thể làm sai tiền, sai hàng hoặc vượt quyền nghiêm trọng. P1: phải sửa trước pilot có giao dịch thật vì gây mất đồng bộ hoặc sai số liệu vận hành. Mức ưu tiên là nhận định kỹ thuật cho dự án này.

### F01 — P0: Khách có thể tự quyết số tiền giảm giá

**Bằng chứng:** `server/src/modules/orders/orders.service.ts:272–281` nhận trực tiếp `totals.discount` rồi chỉ kẹp trong tổng giá trị đơn. `voucherCode` không bắt buộc; kết quả `discount` từ `voucherService.consume` tại dòng 439–455 cũng không được dùng để tính lại tổng.

**Hậu quả:** gửi mức giảm đủ lớn, không cần voucher, có thể tạo đơn 0đ và trạng thái PAID. Probe đã tái hiện: tiền hàng 100.000đ, VAT 10.000đ, ship 30.000đ → tổng 0đ, giảm 140.000đ, PAID.

**Sửa:** server tự tính giảm giá từ voucher và quyền hưởng khuyến mãi; không có voucher/chương trình hợp lệ thì mức giảm là 0. Tính lại toàn bộ báo giá và kiểm tra hạn mức trong cùng luồng chốt đơn.

### F02 — P0: Webhook chuyển khoản bỏ qua xác thực khi thiếu header

**Bằng chứng:** `server/src/modules/payment/payment.controller.ts:178–215` chỉ kiểm tra chữ ký nếu có cả secret và signature, hoặc API key nếu có cả key và authorization. Không có nhánh từ chối khi thiếu hai header. `app.module.ts:108–114` chỉ đăng ký guard toàn cục về giới hạn tần suất, không có guard đăng nhập toàn cục để bù lại.

**Hậu quả:** request không xác thực vẫn đi vào xử lý giao dịch; payload chứa mã đơn và đủ số tiền có thể dẫn tới ghi nhận đã thanh toán. Probe đã xác nhận gọi xử lý với HTTP 200 dù đã cấu hình secret/key nhưng request không có header.

**Sửa:** bắt buộc cơ chế xác thực đã cấu hình; thiếu/sai thông tin phải bị từ chối. Không khởi động kênh webhook thật khi thiếu cấu hình xác thực. Kiểm tra chiều giao dịch, tài khoản nhận, mã giao dịch duy nhất và đối chiếu chính xác đơn/phương thức thanh toán.

### F03 — P0: Quyền sở hữu giỏ hàng và một số dữ liệu chưa được bảo vệ

**Bằng chứng:** `server/src/modules/cart/cart.controller.ts:18–138` không có guard cho đọc/thêm/sửa/xóa giỏ; userId đến từ URL/body. `orders.service.ts:163–183` lấy giỏ theo ID mà không so với người đang đặt. `orders.controller.ts:182–195` trả chi tiết đơn theo mã mà không kiểm tra chủ sở hữu, trong khi đường lấy theo ID có `assertOrderAccess`. `payment.controller.ts:125–147` và `267–277` cũng không có guard; đường COD trả cả đối tượng order (`payment.service.ts:248–251`).

**Hậu quả:** khi biết định danh, người khác có thể thao tác giỏ; tài khoản đăng nhập có thể dùng giỏ của người khác để tạo đơn cho mình và xóa giỏ đó. Mã đơn dạng `ORD` + 6 chữ số làm đường đọc theo mã cần được bảo vệ đặc biệt. Probe đã tái hiện checkout giỏ có `userId=victim` bằng người mua `buyer` mà không bị chặn.

**Sửa:** lấy danh tính từ phiên đăng nhập và kiểm tra quyền sở hữu trên mọi thao tác. Nếu hỗ trợ guest, cần cơ chế định danh guest riêng. Áp dụng cùng quy tắc truy cập cho chi tiết đơn, giỏ và payment; không coi việc biết ID/mã đơn là quyền truy cập.

### F04 — P0: Bán hàng không đồng bộ sổ tồn theo kho

**Bằng chứng:** giữ hàng và xuất hàng tại `orders.service.ts:403–425`, `769–802` chỉ ghi `Variant`; không phân bổ kho, không cập nhật `WarehouseInventory`, không tạo phiếu xuất bán hoặc tiêu thụ lô. Trong khi nhập/xuất thủ công cập nhật tồn kho riêng, tổng tồn và lô tại `inventory.service.ts:551–645`, `722–754`. `Order`/`OrderItem` chưa có quan hệ phân bổ kho (`schema.prisma:233–304`). API sửa tồn còn ghi trực tiếp `WarehouseInventory` tại `inventory.service.ts:266–282` mà không đồng bộ tồn tổng.

**Hậu quả:** có hai sổ tồn có thể lệch ngay sau một đơn bán; kho vẫn thấy hàng chưa xuất. Xuất thủ công theo đơn có thể lại trừ tồn tổng, tạo nguy cơ trừ hai lần. Không có đủ dấu vết kho/lô/phiếu để đối soát trọn vòng đời bán hàng.

**Sửa:** tạo phân bổ kho và dòng reservation cho đơn; dùng chung cơ chế biến động tồn cho xuất bán/nhập trả/chuyển kho. Tồn tổng, tồn theo kho, lô/serial và sổ biến động phải được cập nhật nhất quán và đối soát được.

### F05 — P0: Hoàn tiền hoặc thất lạc có thể biến thành hàng bán được

**Bằng chứng:** `order-status.helper.ts:107–118` cho hoàn On Hand khi chuyển REFUNDED hoặc FAILED sau xuất kho. `orders.service.ts:789–802` cộng toàn bộ số lượng và đưa serial về IN_STOCK. Khi bật đồng bộ GHN, `orders.service.ts:1633–1638` chuyển sự cố lost/damage sang FAILED.

**Hậu quả:** hoàn tiền thiện chí không thu hàng, hàng thất lạc hoặc hư hỏng đều có thể tăng tồn bán được. Chưa có bước bắt buộc nhận trả/QC trước khi tái nhập.

**Sửa:** tách quyết định hoàn tiền khỏi tiếp nhận hàng trả. Chỉ nhập lại khi kho thực nhận và xác định hàng bán được; hàng mất/hỏng đi luồng tổn thất hoặc cách ly. Không tự trả serial về tồn bán được theo trạng thái tài chính.

### F06 — P0: Hoàn một phần bị ghi thành hoàn toàn bộ; đơn đã hủy có thể kẹt sau khi trả tiền

**Bằng chứng:** `requestRefund` cho nhập amount một phần và nhận cả đơn CANCELED (`orders.service.ts:2099–2106`, `2151–2181`). Nhưng `reviewRefund` đánh tất cả payment PAID thành REFUNDED và chuyển cả đơn sang REFUNDED (`2290–2303`), kéo theo hoàn toàn bộ tồn. Bảng chuyển trạng thái không cho CANCELED → REFUNDED (`order-status.helper.ts:62–63`). Router/provider có thể đã trả tiền và ghi yêu cầu COMPLETED trước các bước này (`refund-router.service.ts:58–90`, `wallet-refund.provider.ts:38–51`).

**Hậu quả:** hoàn 100.000đ của đơn 1.000.000đ có thể bị ghi như hoàn cả đơn, mất căn cứ phần còn lại và cộng toàn bộ hàng. Với đơn đã hủy có khoản online PAID, tiền có thể đã hoàn nhưng đổi trạng thái đơn lại thất bại; gọi lại bị chặn vì yêu cầu không còn APPROVED.

**Sửa:** có sổ tiền hoàn theo payment, số tiền hoàn lũy kế và trạng thái hoàn một phần. Cho hoàn khoản đã thu của đơn hủy mà vẫn giữ trạng thái hủy. Thiết kế bước thực thi/đối soát có thể tiếp tục sau lỗi; không hoàn lại tiền chỉ vì cập nhật trạng thái thất bại. Gắn hàng trả với dòng hàng và số lượng riêng.

### F07 — P0: Cộng tiền ví có thể ghi đè số dư khi đồng thời

**Bằng chứng:** `wallet.service.ts:79–85` đọc số dư, cộng trong bộ nhớ rồi ghi giá trị tuyệt đối, không có điều kiện số dư cũ hoặc khóa dòng như `debit`.

**Hậu quả:** hai lần cộng hợp lệ cho hai yêu cầu khác nhau có thể chỉ giữ lần ghi cuối dù đều có lịch sử giao dịch. Probe với cùng snapshot ban đầu 0, cộng 100 và 200 cho kết quả 200 thay vì 300. Đây là giả lập interleaving ở lớp service, chưa phải test giao dịch PostgreSQL thật.

**Sửa:** tuần tự hóa thao tác trên cùng ví hoặc dùng phép cộng nguyên tử kết hợp ghi sổ nhất quán; duy trì ràng buộc chống lặp theo nghiệp vụ. Kiểm thử cộng/cộng và cộng/trừ đồng thời.

### F08 — P1: Đổi trạng thái đơn, duyệt phiếu kho và giữ hạn mức hoàn chưa chống xử lý đồng thời đầy đủ

**Bằng chứng:** `updateOrderStatus` đọc/validate trước transaction rồi cập nhật chỉ theo ID (`orders.service.ts:624–680`); hai thao tác chuyển SHIPPING có thể cùng trừ tồn tại dòng 769. `completeStockMovement` kiểm tra trạng thái trước transaction và đánh COMPLETED cuối cùng chỉ theo ID (`inventory.service.ts:526–552`, `656–660`). `decreaseStock` và `adjustReservation` đọc kiểm tra rồi tăng/giảm không kèm điều kiện tồn ở UPDATE (`678–703`, `729–748`). Hạn mức hoàn tính ở ngoài transaction trước khi tạo yêu cầu (`orders.service.ts:2165–2204`).

**Hậu quả:** rủi ro trừ/xả tồn hai lần, duyệt phiếu hai lần, xuất vượt tồn và giữ hạn mức hoàn vượt số đã trả. Transaction đơn thuần chưa bảo đảm một nghiệp vụ chỉ chạy một lần.

**Sửa:** kiểm tra trạng thái/hạn mức dưới khóa hoặc UPDATE có điều kiện, kiểm tra số dòng bị thay đổi; bổ sung khóa chống lặp cho từng nghiệp vụ. Checkout cũng cần chống gửi lại cùng yêu cầu: giỏ được đọc trước transaction và hiện chưa có khóa idempotency cho tạo đơn.

### F09 — P1: Callback thanh toán có thể làm sai trạng thái đã thu tiền

**Bằng chứng:** `payment.service.ts:208–215` khi VNPay thất bại cập nhật mọi payment của đơn thành FAILED, không lọc PENDING hay provider. Nhánh thành công dùng trạng thái đơn để quyết định đã ghi nhận (`157–174`), trong khi đơn có thể được xác nhận/xử lý vì lý do vận hành. Webhook ngân hàng dùng cách tương tự (`325–339`), tìm đơn bằng cả phép contains (`302–313`) và không kiểm tra chiều tiền vào trong vòng lặp xử lý.

**Hậu quả:** callback thất bại đến muộn có thể ghi đè khoản ví/VNPay đã PAID; webhook đến sau khi đơn được xác nhận có thể bị bỏ qua dù khoản tiền chưa ghi nhận. Sai khớp mã hoặc chiều giao dịch làm giảm độ tin cậy đối soát.

**Sửa:** quản lý từng lần thanh toán riêng, đối chiếu provider, số tiền, mã giao dịch, chiều tiền và trạng thái của payment. Thành công đã ghi nhận không bị hạ bởi sự kiện thất bại cũ. Không suy ra tình trạng thu tiền từ trạng thái giao hàng.

### F10 — P1: Webhook được xác nhận thành công trước khi lưu bền vững

**Bằng chứng:** `payment.controller.ts:224–234` trả thành công rồi chạy nền; lỗi tại `257–264` chỉ log. `shipping.controller.ts:108–111` cũng trả success sau khi bắt lỗi áp dụng GHN. Chưa có cơ chế hàng đợi bền vững trong các đường xử lý này.

**Hậu quả:** khởi động lại tiến trình hoặc lỗi DB có thể làm mất sự kiện dù đối tác đã nhận phản hồi thành công. Logic dedup shipment còn có thể tìm thấy event đã ghi rồi return trước khi hoàn tất cập nhật đơn (`orders.service.ts:1348–1356`).

**Sửa:** lưu sự kiện vào inbox/hàng đợi bền vững trước khi ACK; worker có retry, trạng thái xử lý và đường xử lý lại. Phân biệt sự kiện đã nhận với đã áp dụng thành công; bổ sung công việc đối soát định kỳ.

### F11 — P1: GHN lỗi thì quay lại tin phí ship phía khách; kích thước hàng chưa thực tế

**Bằng chứng:** `orders.service.ts:235–241` fallback `totals.shippingFee` không giới hạn môi trường dev. Probe đã tái hiện phí 0 khi GHN lỗi. Phí và vận đơn ước trọng lượng 500g/sản phẩm, tối đa 20kg; kích thước gói cố định 20×15×10 tại `shipping.service.ts:268–295`.

**Hậu quả:** mất kiểm soát cước khi dịch vụ lỗi; đặc biệt không phù hợp khi bán TV, tủ lạnh hoặc hàng cồng kềnh. Mô hình cước không phản ánh kiện hàng thực và kho xuất.

**Sửa:** dùng báo giá server có thời hạn hoặc biểu phí dự phòng do doanh nghiệp quản lý; không dùng giá khách gửi làm giá quyết toán. Lưu trọng lượng/kích thước thực, quy tắc đóng kiện và dịch vụ giao hàng phù hợp loại hàng.

### F12 — P1: Báo cáo “thực thu” cộng cả phần chưa thanh toán

**Bằng chứng:** `analytics.service.ts:53–61` chỉ cần một payment PAID là cộng toàn bộ `order.total`. Khoản tiền payment không được select. Đơn đã hủy/thất bại bị loại khỏi cả tập dữ liệu tại dòng 11–15, kể cả trường hợp đã thu và chưa hoàn.

**Hậu quả:** ví trả 100.000đ + COD còn chờ 900.000đ có thể được báo thực thu 1.000.000đ. Tiền còn phải hoàn của đơn hủy biến mất khỏi báo cáo này. COD DELIVERED được đánh PAID ngay (`orders.service.ts:714–724`), chưa có sổ thể hiện đối tác đã chuyển COD về doanh nghiệp.

**Sửa:** tách giá trị đặt hàng, doanh thu bán hàng, tiền đã thu, tiền COD bên vận chuyển đang giữ, tiền đã nhận và tiền hoàn. Thực thu tính từ giao dịch tiền, không cộng tổng đơn vì có một payment PAID.

## Những phần cần hoàn thiện hoặc chốt với doanh nghiệp

| Phân hệ | Nhận xét và bằng chứng | Việc cần làm |
|---|---|---|
| Flash sale | `getFlashSalePrice` và `incrementSoldCount` chỉ có định nghĩa, không thấy caller trong `server/src`; checkout dùng giá trên Variant (`orders.service.ts:252`). Giá và hạn mức FlashSaleItem là nguồn riêng. | Nối giá/hạn mức flash sale vào bước chốt đơn, cập nhật số giữ/đã bán nguyên tử; kiểm thử giá hiển thị đến giá thu thực tế. |
| Giao hàng | Mặc định GHN chỉ ghi timeline, không đồng bộ trạng thái đơn, trừ khi `GHN_WEBHOOK_STATUS_SYNC=true` (`orders.service.ts:1570–1579`); đồng thời có gán shipper nội bộ. | Chốt mô hình GHN, nội bộ hoặc cả hai theo từng shipment. Nếu giao qua GHN, không để đơn phụ thuộc shipper nội bộ xác nhận mới hoàn tất. Đây là lựa chọn nghiệp vụ cần xác nhận, không mặc định coi việc tắt sync là lỗi. |
| Thuế và chứng từ | VAT là một tỷ lệ môi trường cho cả giỏ (`orders.service.ts:258–270`). Email invoice là mẫu email (`email.service.ts:186–223`); chưa thấy luồng chứng từ hóa đơn điện tử trong phần đã rà soát. | Chốt giá đã gồm/chưa gồm thuế, thuế theo mặt hàng, làm tròn và phân bổ giảm giá; xác định tích hợp chứng từ theo yêu cầu của doanh nghiệp. Chưa thực hiện đánh giá tuân thủ pháp lý. |
| Phân quyền nhân sự | Schema chỉ có USER/ADMIN/SUPPLIER/SHIPPER (`schema.prisma:563–568`); quản lý kho sử dụng ADMIN chung (`inventory.controller.ts:53–55`). JwtAuthGuard lấy role từ token mà không đọc trạng thái người dùng (`jwt-auth.guard.ts:14–25`). | Phân quyền kho, bán hàng, CSKH, kế toán; ngưỡng duyệt hoàn/điều chỉnh ví; thu hồi quyền có hiệu lực khi nghỉ việc hoặc đổi vai trò. |
| Loyalty | Cộng điểm khi thanh toán đủ bằng ví (`orders.service.ts:388–391`) và khi giao/hoàn tất; chưa thấy đường đảo điểm khi hủy/hoàn trong module loyalty. | Chốt thời điểm ghi nhận và thu hồi điểm; tránh mua bằng ví rồi hủy mà vẫn giữ điểm; xử lý điểm đã đổi voucher. |
| PO và nhận hàng | Có PO, QC và nhập từng phần. `applyImportToPurchaseOrder` bỏ qua dòng không thuộc PO và không chặn nhận vượt (`inventory.service.ts:758–788`). | Chốt dung sai nhận dư, quy trình trả NCC, duyệt chênh lệch, công nợ/thanh toán NCC hoặc tích hợp hệ thống kế toán. |
| Serial/lô | Gán serial khi checkout là best-effort, không bắt đủ số, chọn toàn hệ thống và không gắn kho xuất (`orders.service.ts:71–88`). | Phân loại hàng bắt buộc serial; khóa/gán serial khi picking theo kho/lô; giữ dấu vết giao, nhận trả và bảo hành. |
| Chất lượng kiểm thử | Chưa thấy bộ kiểm thử chuyên cho orders/payment/inventory/wallet. Nhiều spec cũ chỉ kiểm tra khởi tạo; E2E shopping gọi `/auth/login`, `/auth/register` trong khi app hiện có `/auth/page.tsx`. | Viết kiểm thử luồng tiền–kho và tình huống lỗi thực tế; cập nhật E2E theo giao diện hiện tại. Không kết luận các test đang fail vì chưa chạy đầy đủ. |
| Triển khai/vận hành | CI cho unit test `continue-on-error: true` (`ci.yml:42–44`); deploy dựa trên CI success. Healthcheck server gọi `/api`, nơi cũng phục vụ Swagger (`main.ts:83–88`, `docker-compose.prod.yml:23–28`). | Cho kiểm thử nghiệp vụ chặn phát hành; readiness kiểm tra DB/phụ thuộc thiết yếu; chứng minh phục hồi backup, cảnh báo lỗi tiền/kho, chạy lại job và rollback an toàn trên staging. Tài liệu backup không phải bằng chứng đã diễn tập. |

## Luồng nghiệp vụ mục tiêu để nghiệm thu

1. **Mua hàng:** xác thực chủ giỏ → đọc lại sản phẩm/giá → tính khuyến mãi/thuế/cước trên server → lưu báo giá → phân bổ kho và giữ hàng → tạo đơn/payment với khóa chống lặp.
2. **Thu tiền:** nhận sự kiện đã xác thực → lưu bền vững → chống lặp theo giao dịch đối tác → đối chiếu đúng khoản phải thu → ghi tiền/lịch sử. Khoản đến muộn sau hủy đi luồng đối soát hoặc hoàn, không bị bỏ qua im lặng.
3. **Xuất/giao:** xác nhận → picking theo kho/lô/serial → đóng kiện → xuất kho đúng một lần → bàn giao carrier → giao thành công hoặc xử lý sự cố. Đối soát COD là bước riêng.
4. **Hủy trước xuất:** chốt trạng thái dưới kiểm soát cạnh tranh → xả đúng reservation → dừng vận đơn nếu đã tạo → hoàn khoản đã thu → xử lý voucher/điểm. Các đường hủy admin và khách phải có cùng tác động nghiệp vụ.
5. **Trả/hoàn:** yêu cầu theo dòng hàng/số lượng → duyệt → tiếp nhận và QC hàng trả khi có → phân loại bán được/hỏng/mất → hoàn tiền đúng số và đúng kênh → cập nhật số đã hoàn/điểm/chứng từ. Hoàn tiền không tự làm tăng tồn.
6. **Mua/nhập:** PO được duyệt → NCC xác nhận → nhận từng phần → QC → nhập kho/lô/serial → xử lý chênh lệch, trả NCC và công nợ.

## Điều kiện tối thiểu để chuyển sang pilot thật

| Nhóm | Tình huống nghiệm thu bắt buộc |
|---|---|
| Giá và quyền | Không voucher thì không thể tự giảm; voucher bị sửa giá trị bị từ chối/tính lại; mọi API giỏ/đơn/payment chặn truy cập chéo tài khoản. |
| Thanh toán | Webhook thiếu/sai xác thực bị chặn; retry không thu hai lần; thất bại đến sau thành công không hạ PAID; đủ/thiếu/thừa tiền, chuyển ra và tiền đến sau hủy đều có kết quả đối soát. |
| Đồng thời | Hai lần checkout cùng khóa chỉ một đơn; một món cuối chỉ bán cho một khách; hai yêu cầu SHIPPING/duyệt phiếu chỉ biến động tồn một lần; hai lệnh cộng ví không mất tiền; tổng hoàn không vượt tiền đã thu. |
| Kho | Một đơn bán giữ/xuất đúng kho, lô, serial; tồn tổng khớp tổng tồn kho; hàng mất/hỏng không tự tái bán; trả một dòng không nhập lại cả đơn. |
| Hoàn tiền | Hoàn một phần giữ đúng phần còn lại; đơn đã hủy vẫn hoàn được khoản đã thu; lỗi sau khi chuyển tiền có thể tiếp tục đối soát mà không trả hai lần. |
| Vận chuyển | GHN/nội bộ có bên chịu trách nhiệm cập nhật rõ ràng; cước hàng cồng kềnh đúng; giao thất bại/giao lại/trả hàng và COD đối soát được. |
| Báo cáo | Ví + COD chưa thu không tính toàn bộ là thực thu; đơn hủy đã thu/chưa hoàn còn hiển thị nghĩa vụ hoàn tiền. |
| Vận hành | Build và kiểm thử nghiệp vụ chặn phát hành; diễn tập DB restore/rollback; mất tiến trình sau ACK không mất sự kiện; có cảnh báo và người xử lý tiền/kho lệch. |

## Thứ tự thực hiện đề xuất

1. Đóng các lỗ hổng tiền và quyền: F01–F03, F07; bổ sung kiểm thử tái hiện trước khi sửa.
2. Thống nhất mô hình tồn và vòng đời hoàn: F04–F06, F08; làm chuẩn các bất biến tiền–hàng.
3. Sửa đối soát thanh toán, độ bền webhook, cước và báo cáo: F09–F12.
4. Chốt SOP giao hàng/nhập/trả, vai trò nhân sự, thuế/chứng từ và phần tích hợp cần cho doanh nghiệp mục tiêu.
5. Chạy UAT trên staging với PostgreSQL và sandbox đối tác, kiểm thử cạnh tranh, phục hồi sự cố; sau đó mới cân nhắc pilot giới hạn.

Không có cơ sở để gán một tỷ lệ phần trăm “hoàn thiện doanh nghiệp” hoặc cam kết thời gian sửa chỉ từ số lượng màn hình. Mốc quyết định nên là các tình huống nghiệm thu trên đã có bằng chứng đạt hay chưa.
