# Giao thức Tới Tay v1

Mỗi phiên chuyển một tệp giữa hai thiết bị. Hai kết nối có nhiệm vụ riêng. Máy chủ biết cách ghép hai đầu. Các client tự xử lý tệp. Xem [máy chủ](../src/rooms.rs), [điều phối trên web](../web/src/session/connection.ts), [truyền trên web](../web/src/transfer/index.ts) và [truyền trên CLI](../cli/src/transfer.rs).

## Ghép hai thiết bị

Mở WebSocket cùng origin tại `/ws` và truyền JSON dạng text. Kích thước tối đa 32 KiB mỗi thông điệp. Không có trường đích do bên gửi chọn. Server xác định đích dựa trên socket đã được duyệt.

| Client gửi | Server trả về |
|---|---|
| `create {name}` | `created {code, expiresIn, token}` |
| `join {name, code}` | Người nhận nhận `pending {token}`, người gửi nhận `request {name}` |
| Người gửi `approve` | Cả hai nhận `paired {name, iceServers, generation}`. Tên là tên đầu kia. |
| Người gửi `reject` trước khi duyệt hoặc một bên `leave` | Hai bên nhận `ended {reason}`, phiên bị xóa |
| `signal {generation, data}` | Đầu kia nhận `signal {data}` với SDP hoặc ICE |
| `resume {token}` | Xác nhận quyền của socket mới, trả `paired` cho hai bên hoặc `away` nếu đang chờ đầu kia |

Ví dụ thông điệp thực tế trên dây.

```json
{"type":"join","code":"01234567","name":"Máy Mac"}
```

Server sinh mã số ngẫu nhiên, giữ số 0 ở đầu. Khi đã có một yêu cầu, người thứ ba không thể tham gia. Hạn 5 phút tính từ khi tạo, bao gồm thời gian chờ duyệt. Sau khi duyệt, phiên có hạn 24 giờ. Mất kết nối trước khi duyệt sẽ đóng phiên. Mỗi thiết bị được cấp token 32 byte riêng, không nằm trên URL, QR hay localStorage.

Khi đứt kết nối, bên còn lại nhận `away`. Web thử lại với thời gian chờ tăng dần. Sau khi duyệt, máy chủ cho phép giành lại đúng vai trò trong 90 giây bằng token của vai trò đó. Mỗi lần nối lại tăng `generation`. Thông điệp báo hiệu cũ bị bỏ qua, kể cả khi cả hai máy đổi mạng cùng lúc. Lượt đầu mặc định là 0. CLI hiện chỉ hỗ trợ lượt đầu. Người gửi luôn tạo SDP offer. Không ghi token, SDP hay ICE vào log.

## Truyền tệp

Dùng một DataChannel tên `toitay-v1`, tin cậy và có thứ tự. JSON điều khiển tối đa 4 KiB, có `v=1`, `id` gồm 32 ký tự hex thường, và `kind` như dưới đây. Một kênh chỉ phục vụ một ID. Khối nhị phân chỉ chứa byte tệp. Thứ tự của kênh và vị trí bắt đầu đã thỏa thuận xác định vị trí của mỗi khối.

```text
Gửi                                               Nhận
     ── offer {name, size, frame} ────────────────▶
     ◀──────────────────────────── ready {offset} ──
     ── binary × n ──────────────────────────────▶
     ◀────────────────────────────── ack {offset} ──
     ── finish {digest} ─────────────────────────▶
     ◀───────────────────────── verified {digest} ──
     ◀────────────────────────── complete {saved} ──
```

- Chỉ gửi byte khi có `ready`. `offset` là số byte liên tục đã xử lý. Khối thường dài 16 KiB hoặc nhỏ hơn nếu cần để tôn trọng giới hạn SCTP. Chỉ khối cuối có thể ngắn. Tệp rỗng đi thẳng tới `finish`.
- Tối đa 1 MiB chưa có xác nhận. Bên nhận cập nhật SHA-256 và ghi theo thứ tự, phản hồi mỗi 128 KiB hoặc khi hết tệp. Trên web, dừng đọc khi hàng đợi DataChannel đạt 512 KiB và tiếp tục khi giảm về 256 KiB. Bộ nhớ nội bộ trình duyệt và hệ điều hành nằm ngoài các giới hạn này.
- Khi thay kênh, lặp lại `offer` cùng ID, tên và kích thước. Đợi thao tác ghi đang thực hiện xong, bỏ các khối chưa bắt đầu ghi và dùng `ready` với vị trí đã xử lý. Bên gửi chỉ băm phần chưa từng băm. Nếu mất biên nhận cuối, bên nhận gửi lại hai biên nhận. Nối lại không tồn tại qua lần tải lại trang.
- `digest` là SHA-256 dạng hex thường. Sai kích thước, thứ tự, ID hoặc hash sẽ hủy luồng ghi. Một đầu có thể ngắt bằng `cancel` hoặc `error`. Web dừng nếu đang truyền mà không có tiến độ trong 90 giây. Người gửi chỉ thấy thành công sau `verified` khớp và `complete`.
- `saved=true` chỉ sau khi đã đóng tệp đích thành công. Nếu còn phải bấm **Lưu tệp**, kể cả OPFS, trả `saved=false`. Web giữ URL cục bộ tới khi người dùng bấm **Xong**. Tránh đóng hoặc hủy trong lúc trình duyệt đang tải bản sao xuống.
- OPFS dùng tên ngẫu nhiên trong thư mục riêng `toitay-receive-v1`. Web Locks bảo vệ bản tạm khỏi tab khác. Thoát đột ngột có thể để lại dữ liệu. Lần mở sau ứng dụng thử xóa các bản tạm không còn khóa. Nếu dùng máy mượn, xóa dữ liệu trang và tệp đã tải khi dùng xong.

## Ranh giới tin cậy

DataChannel sử dụng DTLS, kể cả qua TURN. SHA-256 kiểm tra dữ liệu nhận so với nội dung bên gửi đã băm. Bên nhận có thể tự khai tên và trạng thái lưu. Không dùng biên nhận để chứng minh danh tính hoặc làm bằng chứng pháp lý. Mô hình này tin cậy mã JavaScript được phục vụ, dịch vụ báo hiệu và hai thiết bị. Xem [RFC 8827](https://www.rfc-editor.org/rfc/rfc8827.html#section-4.3).
