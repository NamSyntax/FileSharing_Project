# Chạy và triển khai Tới Tay

## Một máy hoặc mạng nội bộ

Bản Linux chứa `toitay-server`, thư mục `web/dist` và CLI `bin/toitay`. Giữ nguyên cấu trúc này và chạy từ thư mục đã giải nén. Không cần cài Rust hay Node trên máy chạy bản dựng. Kiểm tra checksum từ thư mục chứa hai tệp tải xuống trước khi giải nén.

```sh
sha256sum -c toitay.tar.gz.sha256
mkdir -p toitay
tar xzf toitay.tar.gz -C toitay
cd toitay
./toitay-server
```

Mặc định chỉ lắng nghe trên `127.0.0.1:5000`. Để thử hai thiết bị cùng Wi-Fi tin cậy, đặt `BIND` bằng địa chỉ LAN của máy chủ và cổng. Ví dụ với máy có IP `192.168.1.20`.

```sh
BIND=192.168.1.20:5000 ./toitay-server
```

Từ mã nguồn có thể dùng `BIND=192.168.1.20:5000 make run` hoặc `LISTEN_IP=192.168.1.20 docker compose up --build`. Mở cùng địa chỉ `http://192.168.1.20:5000` trên hai máy. Dùng địa chỉ LAN ngay từ đầu để QR và liên kết có thể mở trên máy khác. Kiểm tra firewall và chế độ cô lập thiết bị của Wi-Fi nếu không kết nối được.

LAN không cần Internet sau khi đã có bản dựng, nếu cả hai máy truy cập được server và kết nối trực tiếp được. HTTP thuần không bảo vệ bước ghép cặp. Các API lưu file, clipboard và cài ứng dụng có thể bị giới hạn ngoài HTTPS hoặc loopback. Chỉ thử HTTP với dữ liệu mẫu trên mạng tin cậy.

## HTTPS và WSS

Chạy một instance phía sau proxy kết thúc TLS. Server lưu phiên trong RAM. Hai socket của cùng phiên phải tới cùng tiến trình. Khởi động lại server sẽ mất phiên và token.

Ví dụ Caddy và chương trình Rust cùng chạy trực tiếp trên host. Tạo DNS cho tên miền của bạn và để Caddy phục vụ HTTPS. [Caddy reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) hỗ trợ WebSocket.

```caddyfile
share.example.org {
    reverse_proxy 127.0.0.1:5000 {
        header_up X-Real-IP {remote_host}
    }
}
```

```sh
PUBLIC_ORIGIN=https://share.example.org TRUSTED_PROXY=127.0.0.1 ./toitay-server
```

Với Compose, sao chép `.env.example` thành `.env`, sửa giá trị và giữ cổng ứng dụng trên loopback. `TRUSTED_PROXY` là một địa chỉ IP của proxy mà **tiến trình Rust thực sự thấy**. Qua mạng bridge của container, địa chỉ này có thể là gateway. Chỉ tin địa chỉ đó khi mọi kết nối từ đó đều qua proxy do bạn quản lý và proxy luôn ghi đè X-Real-IP. Nếu bỏ trống, người dùng sau cùng proxy có thể dùng chung hạn mức.

| Cấu hình | Mặc định và cách dùng |
|---|---|
| `BIND` | `127.0.0.1:5000` cho binary. Trong image, lắng nghe trên cổng 5000 của container. |
| `WEB_ROOT` | `web/dist` tương đối với thư mục làm việc. Chỉ trỏ vào tài nguyên web công khai. |
| `LISTEN_IP`, `PORT` | Chỉ dùng bởi Compose. Mặc định `127.0.0.1` và `5000`. |
| `PUBLIC_ORIGIN` | Origin đầy đủ, có scheme và cổng nếu khác mặc định. Không có đường dẫn. Khi bỏ trống, server so sánh origin HTTP với Host. |
| `TRUSTED_PROXY` | Bỏ trống nếu không có proxy tin cậy. |
| `STUN_URLS` | Danh sách `stun:` cách nhau bằng dấu phẩy. Mặc định rỗng. |
| `TURN_URLS`, `TURN_SECRET` | Khai báo cùng nhau. Ví dụ `turn:turn.example.org:3478?transport=udp,turns:turn.example.org:5349?transport=tcp`. |
| `VITE_RELAY_ONLY` | Đặt `true` **khi build web** để chỉ dùng relay. Cần TURN hoạt động. Tùy chọn chỉ tác động web. |

## TURN

Bản mặc định không sử dụng nhà cung cấp STUN/TURN bên ngoài. Khi hai máy khác mạng, nên cấu hình máy chủ ICE của bạn. STUN hỗ trợ tìm đường trực tiếp. Khi không nối trực tiếp được, TURN cần chuyển tiếp cả luồng. Không bật chế độ relay công khai không xác thực.

- Với [coturn](https://github.com/coturn/coturn), cấu hình TURN REST API bằng `use-auth-secret`, `static-auth-secret` khớp `TURN_SECRET` và `realm` riêng. Dùng bí mật ngẫu nhiên dài, đồng bộ đồng hồ, giữ secret ngoài Git và frontend. Sau khi ghép, Rust cấp thông tin đăng nhập có hạn một giờ. Kiểm tra riêng các lượt truyền rất dài cần gia hạn relay.
- Dùng host relay tách biệt, giới hạn băng thông và số allocation, chặn truy cập mạng nội bộ, loopback, multicast và metadata của hạ tầng. Chỉ mở cổng relay và khoảng UDP đã cấu hình. Nếu dùng TURN/TLS, cấu hình chứng chỉ cho hostname TURN. Proxy HTTP ở trên không thay thế TURN.
- Thử Wi-Fi ↔ mạng di động, cùng LAN và đường relay. Mở **Chi tiết kết nối** khi đang truyền. Đo tỷ lệ ghép thành công, lưu lượng relay, RAM và thời gian từ bấm nhận tới xác nhận. Không đưa tên tệp, mã ghép, token hay SDP vào log.

## Kiểm tra vận hành

`GET /healthz` trả về `ok` nếu tiến trình phục vụ HTTP. Kiểm tra này không nói lên khả năng kết nối WebRTC hay tình trạng TURN. Server giới hạn 256 phòng, 512 socket, 90 lần mở socket và 45 lần tạo, tham gia hoặc nối lại mỗi IP mỗi phút. Mỗi socket chấp nhận tối đa 120 thông điệp trong cửa sổ 10 giây. Nếu triển khai công khai, giới hạn thêm theo lưu lượng thực tế tại proxy.

Trên Linux, từ checkout có Playwright Chromium đã cài, chạy thử TURN trong container tạm trên loopback.

```sh
docker pull docker.io/coturn/coturn:4.7.0-alpine
CONTAINER_RUNTIME=docker make turn
```

Nếu dùng Podman, thay `docker` bằng `podman`. Bài thử kiểm tra cả hai ICE candidate đã chọn và so sánh tệp tải xuống. Các cờ loopback chỉ dùng trong bài kiểm thử. Không lấy cấu hình này làm cấu hình triển khai.

Workflow GitHub Actions kiểm tra mã, Rust, web, trình duyệt, CLI, TURN và Compose trên push hoặc pull request. Chạy thủ công hoặc đẩy tag phiên bản bắt đầu bằng `v` để chạy thêm thử nghiệm 1 GiB và lưu gói Linux x86-64 cùng checksum vào artifacts. Workflow không tự công bố hay triển khai.
