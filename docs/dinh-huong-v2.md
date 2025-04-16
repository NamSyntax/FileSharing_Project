# Tới Tay · Đề xuất cho FileSharing v2

> Gửi tệp, biết khi nào bên kia nhận đủ.

**Hướng đề xuất** là giữ ứng dụng web, giao diện đen trắng và hai thao tác **Gửi tệp** / **Nhập mã**. Mỗi lần ghép nối đúng hai thiết bị đang online. Rust quản lý phiên. Trình duyệt đọc, truyền, kiểm tra và lưu tệp. Thử WebRTC trên mạng thật trước khi chốt đường truyền.

Đây là phương án để thảo luận dựa trên mã nguồn tại `a87597a`. Tên, ngưỡng thử nghiệm và phạm vi sản phẩm đều là đề xuất. Đây là tài liệu lịch sử. Xem [README](../README.md) và [giao thức đã triển khai](protocol.md) để biết hành vi hiện tại.

## 1. Một tình huống đáng làm thật tốt

Bạn vừa quay video bằng điện thoại và muốn chuyển bản gốc sang laptop. Hai máy có thể dùng hai mạng khác nhau. Bạn không muốn đăng nhập tài khoản trên máy mượn. Điện thoại chuyển từ Wi-Fi sang 4G khi tệp đã đi được 60%. Bạn cần biết mình còn phải giữ tab mở bao lâu, và khi nào có thể yên tâm đóng nó.

1. Trên điện thoại, chọn **Gửi tệp** rồi chọn video ngay. Hiện QR, liên kết mời và mã ngắn. Không cần đợi tạo phòng xong mới chọn tệp.
2. Trên laptop, mở liên kết hoặc chọn **Nhập mã**. Người gửi duyệt yêu cầu ghép cặp. Người nhận xem tên, dung lượng, khả năng lưu rồi bấm **Nhận**. Từ chối sẽ không tự tải gì.
3. Hiển thị lượng dữ liệu mà đầu nhận đã xác nhận. Khi mạng gián đoạn, giữ nguyên tiến độ và báo **Mất kết nối · Đang thử lại**. Khi ghép lại đúng hai đầu, tiếp tục từ phần đã nhận trong phiên.
4. Cuối lượt, hiển thị **Đang kiểm tra** rồi **Bên kia đã nhận đủ**. Chỉ hiện **Đã lưu** khi có xác nhận ghi tệp thành công. Nếu trình duyệt chỉ cho tải xuống, hiện **Sẵn sàng để lưu**. Không suy ra người nhận đã mở tệp hay đã giữ một bản trên đĩa.

**Giao diện.** Giữ nền `#111`, bố cục lệch trái, chữ lớn, nút trắng và mã monospace từ [CSS hiện tại](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/css/style.css#L48-L90). Dùng một trang responsive, có nhãn và focus bàn phím rõ. Nút đầu mở bộ chọn tệp, hỗ trợ thả vào trang. Mã sai thì ở nguyên ô nhập. Trạng thái **Trực tiếp** hay **Qua máy chuyển tiếp** nằm trong phần chi tiết. Không cần dashboard.

**Thử với người dùng.** Cho 5 người tự chuyển một video giữa điện thoại và laptop, không hướng dẫn. Hỏi họ lúc nào có thể đóng tab và tệp đã nằm ở đâu. Nếu nhiều người hiểu “nhận đủ” là “đã lưu”, sửa câu chữ và thử lại. Nếu nhu cầu chủ yếu là gửi khi bên kia vắng mặt, cần đánh giá lại mô hình lưu tạm trước khi đầu tư sâu vào P2P.

### Đối chiếu sản phẩm

| Tham chiếu | Điều đã có | Lựa chọn cho Tới Tay |
|---|---|---|
| [PairDrop](https://github.com/schlagmichdoch/PairDrop#features) | Phát hiện thiết bị, ghép QR, phòng tạm qua Internet | Ưu tiên một người nhận xác định. Chưa làm danh sách thiết bị lân cận. |
| [LocalSend](https://github.com/localsend/localsend#about) | Ứng dụng truyền trong LAN, không cần Internet | Khởi đầu từ trình duyệt trên máy bất kỳ. LAN ngoại tuyến sẽ là hướng riêng. |
| [FilePizza](https://github.com/kern/filepizza#readme) | WebRTC, tải theo luồng bằng service worker, CLI. Dự án ghi nhận giới hạn bộ nhớ trên Safari. | Đánh giá cách lưu trước khi nhận. Chỉ cam kết cỡ tệp đã thử trên thiết bị đó. |
| [Send Anywhere](https://support.send-anywhere.com/hc/en-us/articles/115003736493-How-can-I-send-files) | Mã dùng một lần và liên kết tải sau là hai luồng khác nhau | Liên kết v2 là lời mời vào phiên trực tuyến. Đóng tab gửi quá sớm sẽ làm gián đoạn lượt chuyển. |
| [WebRTC-FileShare](https://github.com/MatthewTeta/WebRTC-FileShare#readme) | Theo README, có thể tiếp tục sau khi đóng tab trên trình duyệt hỗ trợ chọn và ghi tệp | Khởi đầu với cả hai tab còn mở. Đo trên di động trước khi mở rộng lời hứa. |

Các tính năng riêng lẻ đều đã có tiền lệ. Điều cần kiểm chứng là người dùng có tin tưởng quá trình nhận, xử lý được sự cố và muốn dùng lần nữa hay không. Bảng trên đối chiếu tài liệu do từng dự án công bố, chưa phải kiểm thử độc lập các đối thủ.

### Tên

| Tên | Hợp với hướng nào | Điểm cân nhắc |
|---|---|---|
| **Tới Tay** · `toitay` | Biên nhận là điểm chính. Sau này có thể dùng `toitay send video.mp4`. | Dễ nhớ bằng tiếng Việt. Dạng không dấu dễ lẫn với “tời tay”. |
| **Gửi Gọn** · `guigon` | Ưu tiên ít thao tác, giao diện nhỏ gọn | Có thể khiến người dùng tưởng ứng dụng nén tệp. |
| **SangTab** · `sangtab` | Chuyển nhanh giữa hai trình duyệt | Gợi nhầm thao tác đổi tab và hơi hẹp nếu mở rộng sang CLI. |

Tại lần tra cứu, [crates.io](https://crates.io/api/v1/crates/toitay) và [npm](https://registry.npmjs.org/toitay) đều trả HTTP 404 cho `toitay`. Đó chỉ là kết quả tra cứu gói công khai. Tên miền, tên tổ chức, quyền đăng ký và nhãn hiệu chưa được xác minh. Giữ tên repo cho tới khi chốt nhận diện.

## 2. Vì sao nên sửa giao thức trước

| Dấu hiệu trong mã | Hệ quả | Thay đổi nên làm |
|---|---|---|
| [server.js](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/server.js#L13-L29) chuyển tiếp theo `uid` do client cung cấp. [Bên gửi](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/code.js#L23-L28) chỉ nhớ một `receiverID`. | Người vào sau có thể thay đích nhận. “Phòng nhiều người” trong README chưa có mô hình thành viên tương ứng. | Server sở hữu trạng thái ghép, gắn hai socket với hai vai trò, khóa cặp sau khi duyệt. |
| [Bên nhận](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/receiver.js#L10-L22) tự vào màn hình nhận. [Liên kết](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/index.html#L23) trỏ đến localhost. | Mã sai vẫn trông như đã kết nối. Mở từ thiết bị khác trỏ về chính thiết bị đó. | Chờ phản hồi của server, dùng URL cùng origin. |
| [Bên gửi](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/code.js#L36-L76) đọc cả tệp, rồi `Uint8Array.slice` sao chép phần đuôi sau từng 4 KiB. [Bên nhận](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/receiver.js#L46-L60) giữ toàn bộ khối và xin từng khối tiếp. | Lượng sao chép tích lũy tăng bậc hai theo kích thước tệp khi cỡ khối cố định. Mỗi lượt phải chờ một vòng truyền. | Đọc [từng lát của File](https://developer.mozilla.org/en-US/docs/Web/API/Blob/slice) theo vị trí, giới hạn hàng đợi và ghi dần. [TypedArray.slice tạo bản sao](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/TypedArray/slice). |
| [Mỗi lần gửi thêm một listener](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/code.js#L57-L76), [một đối tượng nhận dùng chung](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/receiver.js#L24-L55). Tiến độ gửi cập nhật trước `emit`. | Hai tệp có thể lẫn dữ liệu, 100% không chứng minh bên kia nhận đủ. | Một bộ xử lý cho mỗi kết nối. Mỗi tệp có ID và trạng thái riêng. Bản đầu xử lý tuần tự. |
| [Tên tệp từ phía bên kia được ghép vào HTML](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/js/receiver.js#L31-L37). [Receiver tải thư viện từ CDN](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/public/receiver.html#L32-L34). | Tên tệp có thể bị hiểu như HTML. Đường tải phụ thuộc bên thứ ba. | Dùng [textContent](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html), xử lý tên như dữ liệu, đóng gói mã phía web cùng bản phát hành. |

**Kiểm tra bản cũ.** Hai tab Chromium cục bộ, server và Socket.IO của repo, thay hàm `download` bên ngoài bằng hàm quan sát Blob. Tệp 4.097 byte đến đủ nội dung. Tệp 0 byte cho `NaN%` bên gửi. Khi hai thao tác chọn tệp 1.024 và 3.000 byte diễn ra trước khi lượt đầu kết thúc, cả hai dòng bên gửi hiện 100%, bên nhận hiện 134,13% và cả hai tệp đều không đến hàm tải. Nhập một chuỗi sai vẫn vào màn hình nhận. Chưa đo tần suất gặp lỗi trong thực tế.

**Giá của mỗi lượt chờ.** 100 MiB chia thành 25.600 khối 4 KiB. Nếu mỗi vòng yêu cầu và trả khối mất 50 ms, tốc độ tối đa theo mô hình này khoảng 80 KiB/s, tương đương 21 phút 20 giây trước cả chi phí xử lý. Đây là phép tính giả định. Thay ngôn ngữ phía server vẫn để nguyên số vòng chờ.

### Thử ba đường truyền trên cùng máy

Thời gian từ lúc bắt đầu gửi tệp tổng hợp 4 MiB tới lúc bên nhận tạo được Blob, tính bằng mili giây. Mỗi đường có một lượt làm nóng, sau đó đổi thứ tự chạy giữa các vòng.

| Thử nghiệm | Năm lượt đo (ms) | Trung vị (ms) |
|---|---|---:|
| JS cũ, Socket.IO, chờ sau mỗi 4 KiB | 1333,4 · 1331,8 · 1314,4 · 1235,8 · 1205,7 | **1314,4** |
| Cùng server, đọc theo vị trí, gửi 16 khối × 16 KiB mỗi lượt | 90,1 · 84,7 · 87,3 · 82,1 · 81,8 | **84,7** |
| WebRTC trực tiếp, khối 16 KiB, giới hạn bộ đệm gửi | 4576,1 · 1351,5 · 2972,7 · 1806,5 · 2601,4 | **2601,4** |

**Kiểm tra lặp lại.** Chạy thêm 5 lượt mỗi đường bằng script đính kèm cho cùng thứ tự. Bảng dưới tính trung vị gộp từ cả 10 số đo trên từng đường truyền.

| Thử nghiệm | Năm lượt đo bổ sung (ms) | Trung vị cả hai đợt (ms) |
|---|---|---:|
| JS cũ | 1202,1 · 1183,5 · 1160,7 · 1309,6 · 1214,6 | **1225,2** |
| Socket.IO theo lô | 80,9 · 83,8 · 83,7 · 85,4 · 84,0 | **83,9** |
| WebRTC trực tiếp | 3016,6 · 2584,6 · 1775,4 · 1802,5 · 2560,7 | **2572,65** |

**Ý nghĩa.** Trên máy thử, mẫu theo lô nhanh nhất và WebRTC dao động mạnh. Mẫu theo lô thay cả cách đọc, số lần cập nhật UI và nhịp gửi. Chưa thể tách riêng mức đóng góp từng thay đổi. Cả ba mẫu đều chưa dùng Rust. Lý do đáng thử WebRTC là giảm lượng byte phải qua máy chủ ứng dụng và hỗ trợ đường truyền trực tiếp giữa hai máy.

**Giới hạn.** Chromium headless 151.0.7922.34, Playwright 1.62.1, Node 24.24.0, hai tab trên một máy Linux. Express 4.18.2 và Socket.IO 4.6.1 theo lockfile. Kết nối được thiết lập trước. WebRTC không dùng STUN/TURN ngoài và được ghép qua trình thử nghiệm. Tất cả đều gom dữ liệu thành Blob trong RAM. SHA-256 khớp ở cả 30 lượt đo của hai đợt, kiểm tra sau khi dừng đồng hồ. Chưa tính thời gian ghép, ghi đĩa, phục hồi, kiểm tra trên điện thoại hay mạng thật. [Mã để chạy lại](lab/replay.cjs) nằm riêng trong tài liệu.

## 3. Kiến trúc đề xuất

```text
      Trình duyệt A                             Trình duyệt B
           │   ╲                                     ╱   │
           │    ╲──── WSS ── Rust / Axum ── WSS ────╱    │
           │           ghép cặp · SDP · ICE              │
           │                                             │
           └─────────── WebRTC DataChannel ──────────────┘
                  tệp · tên · xác nhận · hủy
               ưu tiên trực tiếp, có thể qua TURN
```

**Rust ở đâu?** Chọn [Rust stable](https://blog.rust-lang.org/2026/12/24/Rust-1.101.0/), [edition 2024](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/), [Axum với WebSocket](https://docs.rs/axum/latest/axum/extract/ws/index.html), [Tokio](https://tokio.rs/tokio/tutorial/channels), Serde và tracing. Dùng enum để biểu diễn các bước hợp lệ, giới hạn hàng đợi theo kết nối, kiểm thử hết hạn và tranh chấp giữa hai người cùng nhập mã. Một binary phục vụ luôn web tĩnh. Một tiến trình giữ phiên trong RAM là đủ cho bản đầu. Khi khởi động lại, phiên chờ và khả năng tái ghép sẽ mất. Chỉ thêm kho phiên dùng chung khi thực sự cần nhiều máy chủ.

**Trình duyệt làm gì?** TypeScript, Vite, CSS thuần và các API sẵn có. Với vài trạng thái, một hàm chuyển trạng thái được kiểm thử tách khỏi DOM là đủ. Dùng Web Worker cho phần xử lý nặng sau khi đo. Nếu muốn học Rust sâu hơn, băm tệp theo luồng là ứng viên tốt để thử Rust/WASM và đo chi phí sao chép qua biên JS. Giữ UI nhỏ.

**Đường truyền.** [WebRTC cần kênh báo hiệu riêng](https://webrtc.org/getting-started/peer-connections) để trao đổi thông tin kết nối. ICE tìm đường giữa hai đầu, STUN giúp phát hiện địa chỉ công khai. [TURN](https://webrtc.org/getting-started/turn-server) chuyển tiếp lưu lượng mã hóa khi đường trực tiếp không dùng được. Có thể triển khai [coturn với thông tin đăng nhập ngắn hạn](https://github.com/coturn/coturn#readme), giới hạn lưu lượng và phương án TCP/TLS cho mạng hạn chế. TURN cũng có thể bị chặn. Khi đó báo lỗi có cách thử lại. Không tự chuyển sang tải tệp lên kho lưu trữ.

### Các hướng khác và điều kiện đổi quyết định

| Hướng | Khi nào nên chọn |
|---|---|
| WebSocket theo lô qua server | Nếu ưu tiên ra mắt nhanh, vận hành một dịch vụ nội bộ và chấp nhận chi phí băng thông. Đây là mẫu đối chứng đáng giữ. TLS tới server cho phép server đọc dữ liệu. Cần thiết kế riêng nếu muốn giữ bí mật với server. |
| [WebTransport](https://developer.mozilla.org/en-US/docs/Web/API/WebTransport) | Bài toán trình duyệt đến máy chủ HTTP/3 có kiểm soát. Không thay thế trực tiếp liên kết giữa hai trình duyệt. |
| Rust native, [Iroh + iroh-blobs](https://github.com/n0-computer/sendme#readme) | Ưu tiên CLI, thư mục lớn và phục hồi giữa các lần chạy. Đáng cân nhắc nếu chuyên sâu Rust là mục tiêu số một. [Tài liệu Iroh cho trình duyệt](https://docs.iroh.computer/languages/wasm-browser) hiện nêu các kết nối từ browser luôn qua relay. Không mặc định tương thích WebRTC. |
| Rust CLI hoặc [Tauri](https://v2.tauri.app/start/) | Khi người dùng cần gửi từ terminal, chạy nền hay lưu thẳng xuống đĩa. Thử [webrtc-rs](https://github.com/webrtc-rs/webrtc) với web và cùng bộ dữ liệu kiểm thử trước khi cam kết hỗ trợ thêm một client. |
| Liên kết tải sau | Khi hai bên thường lệch giờ. Cần nơi giữ dữ liệu, hạn xóa, hạn tải, xử lý lạm dụng và mô hình mã hóa riêng. Đây là một thay đổi sản phẩm lớn. |

### Ranh giới trong mã

```text
server/src/    main.rs, session.rs, signaling.rs, limits.rs
web/src/       ui/, session/, transfer/, transport/, storage/
protocol/      mô tả thông điệp phiên bản 1, mẫu hợp lệ và mẫu lỗi
tests/         hai trình duyệt, mất mạng, qua TURN, tệp biên
```

Rust xử lý thông điệp tạo, xin vào, duyệt, từ chối, báo hiệu và hết hạn. Server suy ra đích từ cặp đã duyệt. Trình duyệt xử lý bên trong DataChannel theo [mô hình truyền tệp của WebRTC](https://webrtc.github.io/samples/src/content/datachannel/filetransfer/). Tách bộ điều khiển truyền khỏi cách gửi byte và cách lưu. Cùng một bộ kiểm thử có thể chạy với đường truyền giả lập, WebRTC và mẫu đối chứng qua server.

1. **Mời nhận.** Sau khi ghép cặp, gửi `OFFER(transferId, name, size)`. Chờ `ACCEPT` hoặc `REJECT`. Mỗi lần chỉ có một tệp đang truyền. Giới hạn dung lượng và kiểm tra khả năng lưu trước khi nhận.
2. **Truyền.** Một DataChannel có thứ tự, đáng tin cậy. Đọc `file.slice(offset, end)`. Đặt ID và vị trí trong từng thông điệp nhị phân. Thử tổng kích thước thông điệp đến 16 KiB, kể cả header, luôn tuân thủ [maxMessageSize](https://developer.mozilla.org/en-US/docs/Web/API/RTCSctpTransport/maxMessageSize) và [RFC 8831 §6.6](https://www.rfc-editor.org/rfc/rfc8831.html#section-6.6). Dừng bơm dữ liệu khi hàng đợi đầy, tiếp tục bằng [bufferedamountlow](https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/bufferedAmountLowThreshold). Giới hạn cả lượng byte chưa được phía nhận xác nhận để bảo vệ máy ghi chậm.
3. **Xác nhận.** Bên nhận trả `ACK(nextOffset)` gộp theo số byte hoặc thời gian sau khi xử lý xong các khối liên tiếp. `FINISH` kết thúc cả tệp 0 byte. Đối chiếu kích thước và SHA-256 tính tăng dần từ hai đầu. [SubtleCrypto.digest](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest) cần toàn bộ đầu vào, nên với tệp lớn dùng thư viện có [API băm theo luồng](https://docs.rs/sha2/latest/sha2/). Chỉ sau khi kiểm tra thành công mới trả `VERIFIED`. Với luồng ghi trực tiếp, chờ [close() thành công](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable) để báo `SAVED`. Nếu biên nhận cuối bị mất, hiển thị “Chưa có xác nhận” và cho truy vấn lại theo ID.
4. **Gián đoạn.** Giữ tệp nguồn, trạng thái băm, nơi ghi và vị trí liên tục phía nhận khi cả hai tab còn mở. Thử [ICE restart](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/restartIce) hoặc tạo lại kênh. Xác thực lại đúng cặp bằng thông tin phiên riêng, thống nhất vị trí tiếp theo và bỏ dữ liệu lặp. Không băm hai lần phần gửi lại. Khi thiếu trạng thái, yêu cầu gửi lại từ đầu. Đóng tab, khóa máy hoặc trình duyệt hủy trang nằm ngoài cam kết đầu tiên.

### Hai giới hạn cần nói rõ với người dùng

- **Khả năng lưu.** Nếu có [showSaveFilePicker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker), gọi trong thao tác bấm nhận trên HTTPS, ghi theo luồng và xử lý hủy, hết chỗ hoặc mất quyền. Khi chỉ tạo được Blob, khởi đầu với trần thử nghiệm 32 MiB và báo sớm nếu quá lớn. Đo với thiết bị thật để điều chỉnh. [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) có hạn mức, nằm trong vùng riêng của trang và cần bước xuất ra tệp người dùng thấy được. Chỉ nghiên cứu tiếp tục sau tải lại khi có cơ chế chọn lại đúng tệp nguồn, kiểm tra phần đã nhận và xóa dữ liệu tạm.
- **Quyền riêng tư.** [DTLS mã hóa DataChannel](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels), kể cả khi qua TURN. Đường trực tiếp có thể [lộ địa chỉ IP cho đầu kia](https://www.rfc-editor.org/rfc/rfc8828.html). Máy chủ vẫn thấy thông tin kết nối. [RFC 8827 §4.3](https://www.rfc-editor.org/rfc/rfc8827.html#section-4.3) giải thích mức độ tin cậy đặt vào dịch vụ báo hiệu. Mã ghép, tên thiết bị và hash tệp không tự xác minh danh tính. Bản đầu giả định tin cậy bên phục vụ JS và báo hiệu. Không quảng bá khả năng chống máy chủ độc hại.

**Trước khi đưa lên Internet.** Sinh mã và token ngẫu nhiên an toàn ở server, xử lý trùng, hạn mời thử nghiệm 5 phút, vô hiệu mã sau khi duyệt. Mã ngắn chỉ mở yêu cầu ghép, token riêng mới cho phép tiếp tục phiên đã duyệt. Phân biệt hạn mời và hạn kết nối lại. Dùng HTTPS/WSS, kiểm tra Origin, vai trò và kích thước từng loại thông điệp, giới hạn số lần thử, phiên đồng thời và băng thông TURN. Tránh log tên, nội dung, mã, token, SDP hay ICE thô. Xem [OWASP WebSocket Security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).

## 4. Làm theo từng bản có thể dùng thử

| Mốc | Thành quả để dùng thử | Điều kiện qua mốc |
|---|---|---|
| **0 · Đường truyền** | Giữ bản 2023 làm mốc. Đo lại mẫu theo lô và WebRTC trên hai máy thật, cùng Wi-Fi, Wi-Fi ↔ 4G và ép qua TURN. | So thời gian từ bấm nhận tới kiểm tra xong, tỷ lệ ghép thành công, RAM và byte qua relay. Ghi cả ca không kết nối. |
| **1 · Một tệp, hai máy** | Rust cấp mã, duyệt một người, web gửi tệp nhỏ tới 32 MiB có xác nhận. | Mã sai, hết hạn, người thứ ba, từ chối, hủy, tệp rỗng và sát biên khối đều có kết quả đúng. Mất xác nhận cuối không hiện thành công. |
| **2 · Có thể dùng ngoài mạng nhà** | QR và liên kết dùng một lần, STUN/TURN có hạn mức, giao diện điện thoại, triển khai HTTPS. | Thử Chrome, Firefox, Safari và điện thoại thật. Đo tỷ lệ qua TURN theo **byte**. Ghi rõ những môi trường không hỗ trợ. |
| **3 · Gián đoạn và tệp lớn** | Ghi theo luồng ở nơi hỗ trợ, tiếp tục trong phiên. Demo ngắt mạng ở 60% rồi nối lại. | Thử tệp 1 GiB ở đường ghi trực tiếp, bộ nhớ do ứng dụng giữ có giới hạn, khớp hash, không lặp byte. Mô phỏng hết chỗ, mất quyền và đóng tab. |
| **4 · Mở rộng có chọn lọc** | Chọn một nhánh dựa trên nhu cầu đã quan sát, chẳng hạn CLI Rust, nhận trước bằng QR trên laptop, hoặc liên kết tải sau. | Có trường hợp thực tế mà bản web hiện tại chưa xử lý tốt. |

**Cách triển khai dần.** Để bản v2 ở đường dẫn và endpoint riêng trong cùng repo. [Socket.IO không tương thích trực tiếp với WebSocket thuần](https://socket.io/docs/v4/), nên phải chuyển đồng bộ cả client và server. Giữ v1 để đối chiếu cục bộ. Ngay khi khởi tạo Rust, thêm ngoại lệ `!Cargo.lock` sau [quy tắc `*.lock`](https://github.com/NamSyntax/FileSharing_Project/blob/a87597a768738dcb90a2344de506e8ea7c2b73d0/.gitignore#L30) để theo dõi phiên bản phụ thuộc của ứng dụng. Khi đạt mốc 2, cập nhật README sang UTF-8, chốt tên rồi mới cân nhắc đổi remote.

**Mốc nên làm ngay.** Một nhánh thử có hai trình duyệt trên hai máy, trao đổi một tệp 10 MiB và hiện biên nhận. Dùng cùng tệp, cùng mạng, đo 10 lượt mỗi đường truyền. Tách thời gian ghép khỏi thời gian truyền và ghi. Với 10 GiB gửi qua một TURN relay, dự trù xấp xỉ 10 GiB vào và 10 GiB ra chưa tính phần phụ trội của giao thức. Tính chi phí bằng lưu lượng thực tế và bảng giá nhà cung cấp. Dùng kết quả để chọn đường mặc định trước khi đầu tư vào desktop hay hạ tầng nhiều máy.

### Chạy lại phép so sánh cục bộ

Từ thư mục gốc dùng Node và npm, tạo bản sao tạm từ commit cũ để tránh ảnh hưởng đến ứng dụng hiện tại. Playwright dùng một bản Chromium riêng. Script khởi động server gốc trên loopback với cổng ngẫu nhiên, dùng tệp tổng hợp trong RAM và dừng server sau phép thử.

```sh
work=$(mktemp -d)
git archive a87597a | tar -x -C "$work"
cp docs/lab/replay.cjs "$work/"
cd "$work"
npm ci --ignore-scripts
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
npx playwright install chromium
node replay.cjs
```

Script chỉ đo ba đường truyền và kiểm tra nội dung nhận. Các ca 0 byte, gửi chồng và sai mã ở mục 2 được thử riêng. Không dùng số đo cục bộ làm cam kết tốc độ.
