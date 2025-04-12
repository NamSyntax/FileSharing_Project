# Tới Tay CLI

Gửi một tệp từ terminal sang trình duyệt, nhận theo chiều ngược lại hoặc dùng hai terminal. CLI và web dùng chung máy chủ ghép cặp và giao thức WebRTC `toitay-v1`.

## Chạy thử

Khởi động [máy chủ của dự án](../README.md) trên `http://127.0.0.1:5000`. Mở terminal khác tại thư mục gốc để gửi tệp `anh.jpg`.

```sh
cargo build --locked --manifest-path cli/Cargo.toml
./cli/target/debug/toitay send ./anh.jpg
```

Chia sẻ mã 8 chữ số với người nhận. Khi có yêu cầu, kiểm tra đúng thiết bị rồi nhập `y` hoặc `yes`. Nhấn Enter để từ chối. Tên thiết bị do bên kia tự khai, nên xác nhận với người nhận qua kênh riêng.

Người nhận có thể nhập mã trên web hoặc dùng CLI. Thay `01234567` bằng mã vừa nhận.

```sh
./cli/target/debug/toitay receive 01234567 ./anh-da-nhan.jpg --max-bytes 52428800
```

**Lệnh `receive` là thao tác đồng ý nhận.** CLI tự bắt đầu ghi khi người gửi cho phép. Thư mục đích phải tồn tại, tên tệp đích phải mới. `--max-bytes` là tùy chọn, ví dụ trên giới hạn 50 MiB. Nếu bỏ qua, CLI chỉ áp dụng giới hạn số nguyên an toàn của giao thức web. Hãy kiểm tra dung lượng đĩa.

Để dùng trên hai máy, cùng trỏ tới dịch vụ đang chạy. Thay tên miền ví dụ bằng địa chỉ máy chủ của bạn.

```sh
./cli/target/debug/toitay --server https://share.example.org send ./anh.jpg
./cli/target/debug/toitay --server https://share.example.org receive 01234567 ./anh-da-nhan.jpg
```

`--server` nhận origin HTTP hoặc HTTPS. CLI kết nối tới `/ws` bằng WS hoặc WSS và gửi Origin tương ứng. Dùng HTTPS với chứng chỉ tin cậy khi triển khai qua Internet. Cấu hình STUN và TURN ở máy chủ nếu hai đầu ở các mạng khác nhau.

## Dữ liệu và giới hạn

- Mã mời có hiệu lực 5 phút. Mỗi phiên truyền một tệp. Cả hai đầu phải online. Bản CLI này chưa nối lại phiên bị gián đoạn, hãy tạo mã mới để gửi lại.
- CLI gửi từng khối 16 KiB, tối đa 1 MiB chưa xác nhận. Bên nhận xác nhận sau mỗi 128 KiB hoặc khi nhận hết. Thời gian chờ thiết lập WebRTC là 30 giây. Khi chờ phản hồi truyền tệp, CLI dừng sau 90 giây không có dữ liệu, kể cả lúc đợi người nhận bấm chấp nhận.
- Hai bên tính SHA-256 theo luồng. CLI nhận ghi vào tệp tạm `.toitay-*` cùng thư mục đích, kiểm tra nội dung, đồng bộ xuống đĩa rồi công bố tệp bằng `persist_noclobber`. Tên phía gửi chỉ dùng để hiển thị. CLI dọn tệp tạm khi lỗi hoặc khi nhấn Ctrl+C. Tắt nguồn đột ngột hoặc buộc dừng tiến trình có thể để lại tệp tạm.
- CLI gửi chỉ báo thành công khi nhận cả `verified` và `complete`. Trình duyệt trả `saved: false` nếu mới sẵn sàng tải xuống. Nếu mất biên nhận cuối, hãy kiểm tra tệp đích trước khi gửi lại.

## Kiểm thử

Chạy kiểm thử Rust từ thư mục gốc.

```sh
cargo test --locked --manifest-path cli/Cargo.toml
cargo clippy --locked --manifest-path cli/Cargo.toml --all-targets -- -D warnings
```

Để thử hai chiều với trình duyệt, cài các phụ thuộc của web và trình duyệt Playwright. Bài kiểm thử tự mở máy chủ cục bộ trên cổng trống, truyền 2 MiB + 17 byte với tên tệp tiếng Việt và so sánh từng byte. Các lệnh sau dùng thư mục `target` mặc định của Cargo.

```sh
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
pnpm --dir web exec playwright install chromium firefox
cargo build --locked
cargo build --locked --manifest-path cli/Cargo.toml
node cli/interop.cjs
TEST_BROWSER=firefox node cli/interop.cjs
```
