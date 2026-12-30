# Kết quả kiểm tra bản sửa F01–F12

Ngày chạy: 21/10/2026. Mã được kiểm tra trong workspace, dựa trên commit gốc `8d665f15`; chưa commit hoặc triển khai.

| Kiểm tra | Kết quả |
|---|---|
| Backend build qua `npm run test:business` | Đạt |
| `npm test -- --runInBand` | 24 bộ, 57 test đạt |
| `npm run test:business` | 44 test đạt, 0 lỗi, 0 bỏ qua |
| Frontend production build, kiểm tra TypeScript bật | Đạt |
| Áp dụng migration trên PostgreSQL 16 sạch | Đủ 5 migration, gồm 4 migration mới |
| So sánh Prisma schema và cấu trúc DB sau migration | Không có khác biệt |
| Kiểm tra dữ liệu `check:business` trên DB thử nghiệm | Chạy thành công; không thay đổi dữ liệu |
| `git diff --check` | Đạt |

Bộ nghiệp vụ chạy trên PostgreSQL cục bộ riêng, tên `megamart_integrity_test`, và khởi tạo toàn bộ Nest AppModule để kiểm tra HTTP/guard. Các giao dịch kho, ví, hoàn tiền và tranh chấp đồng thời sử dụng DB thật. Mạng đối tác được giả lập, gồm tình huống SePay pending, timeout, thành công, retry và hợp đồng API v2; không phát sinh giao dịch tiền thật.

Hai ca bổ sung cuối xác minh: phân bổ đơn cũ giữ nguyên tổng reservation rồi xuất đúng cả hai sổ; đơn cũ thiếu reservation bị chặn phân bổ/hủy và không làm mất phần giữ của đơn hợp lệ khác.

Các lỗi webhook/SQL được cố tình gây ra trong test để kiểm tra phục hồi; dòng ERROR tương ứng trong log không phải test thất bại.

Frontend build hoàn tất dù có thông báo không lấy được dữ liệu sản phẩm/danh mục do API không chạy ở bước tạo trang tĩnh; kết quả build xác nhận biên dịch và kiểu dữ liệu, không xác nhận kết nối môi trường triển khai.

Chưa kiểm tra giao diện bằng thao tác trình duyệt, tải lớn, backup/restore thực tế hoặc tài khoản GHN/SePay/VNPay của doanh nghiệp. Docker daemon không khả dụng tại máy kiểm tra; build image được cấu hình trong CI nhưng chưa xác nhận đã chạy trên GitHub. Chưa đụng dữ liệu production. Làm theo phần migration và dữ liệu cũ trong [hướng dẫn bàn giao](../business-integrity-fixes.md) trước pilot.

Graft không cài trong môi trường này (`command not found`), nên chưa thể cập nhật đồ thị bằng `graft build`.
