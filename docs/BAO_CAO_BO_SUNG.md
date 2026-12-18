# BÁO CÁO BỔ SUNG AQUAFARM

Tài liệu mô tả luồng và tính năng theo mã nguồn hiện tại của `aqua-project` (API,
firmware) và `aqua-app`. Bảng kiểm thử là kịch bản đề xuất; cột **Kết quả thực tế**
được để trống để ghi nhận sau khi chạy trên môi trường demo. Không xem các kết quả
mong đợi là kết quả kiểm thử đã xác nhận.

## 1. Server/Broker

### Kiến trúc

```mermaid
flowchart LR
    ESP32[ESP32 / firmware]
    Broker[MQTT Broker]
    API[aqua-api / Express]
    RTDB[(Firebase Realtime Database)]
    Auth[Firebase Authentication]
    App[AquaFarm App / Expo]

    ESP32 -->|publish sensors, status| Broker
    Broker -->|subscribe sensors, status| API
    API -->|publish control, config| Broker
    Broker -->|deliver control, config| ESP32
    API <-->|Firebase Admin: đọc/ghi| RTDB
    App -->|REST + Firebase ID token| API
    App -->|Firebase SDK: đăng nhập, nhận ID token| Auth
    App -->|đọc realtime pondsLatest, alerts| RTDB
    App -->|MQTT over WebSocket: subscribe sensors, status| Broker
```

- ESP32 gửi dữ liệu cảm biến mỗi 5 giây; API kiểm tra dữ liệu, cập nhật
  `pondsLatest`, ghi `sensorHistory` theo chu kỳ cấu hình (mặc định 60 giây), và
  xử lý chuyển trạng thái cảnh báo.
- API nhận lệnh điều khiển qua `POST /ponds/:pondId/control`; app không publish
  lệnh MQTT trực tiếp. API gửi lệnh tới ESP32 qua Broker.
- Ngưỡng được lưu trong `ponds/{pondId}/thresholds` và gửi xuống ESP32 qua topic
  `config`.
- App vừa đọc realtime từ Firebase Realtime Database, vừa subscribe MQTT WebSocket
  vào `sensors` và `status`. Lệnh điều khiển, lịch sử, cập nhật ngưỡng và các thao
  tác ghi khác dùng REST API.
- Mobile MQTT hiện cấu hình HiveMQ WebSocket công khai và không gửi username/
  password. Cấu hình Mosquitto mẫu chỉ mở TCP `1883` và ACL mẫu chỉ cấp tài khoản
  `api`, `esp32`; vì vậy cấu hình Mosquitto này chưa đủ để app subscribe MQTT.
  Muốn dùng app với broker riêng cần cung cấp WebSocket tương thích và cấp quyền
  subscribe cho app; hiện app vẫn có luồng đọc latest/alerts trực tiếp từ Firebase.

### Topic MQTT

Topic có dạng `<TOPIC_PREFIX>/<POND_ID>/<kind>`. `TOPIC_PREFIX` phải khớp
`MQTT_PREFIX` của API; `POND_ID` phải là mã ao đã đăng ký và khớp firmware.

| Topic | Hướng và nội dung | QoS publish / subscribe | Retain | Last Will |
|---|---|---|---|---|
| `.../sensors` | ESP32 → Broker → API; app cũng subscribe để hiển thị realtime. Payload JSON gồm cảm biến, trạng thái thiết bị, mode và alert. | ESP32 publish QoS 0; API/app subscribe QoS 0. | Có. Firmware publish retained; API bỏ qua gói cảm biến được gửi lại với cờ retained để tránh xử lý dữ liệu cũ. | Không |
| `.../control` | API → Broker → ESP32; lệnh dạng `pump:1`, `aerator:0`, `feeder:1`, `mode:auto` hoặc `mode:manual`. | API publish QoS 1; ESP32 subscribe mặc định QoS 0 nên mức giao nhận không vượt QoS 0. | Không | Không |
| `.../status` | ESP32 → Broker → API; app cũng subscribe để nhận `online`/`offline`. | Firmware publish `online` QoS 0; API/app subscribe QoS 0. Last Will được cấu hình QoS 1. | Có cho trạng thái online và Last Will. | Có: payload `offline`, QoS 1, retained |
| `.../config` | API → Broker → ESP32; JSON chứa các cặp ngưỡng min/max. | API publish QoS 1; ESP32 subscribe mặc định QoS 0. | Có. Khi xóa ao, API publish payload rỗng retained để xóa cấu hình retained. | Không |

Lệnh subscribe của API dùng QoS 0. Firmware dùng `PubSubClient` với QoS subscribe
mặc định 0. ACL mẫu tại `aqua-api/mosquitto/acl.example` cấp API quyền đọc
`sensors/status`, ghi `control/config`; ESP32 được ghi `sensors/status`, đọc
`control/config`.

## 2. Bảo mật

- **Firebase ID token:** các route API dưới `/users`, `/ponds` và upload xác thực
  `Authorization: Bearer <Firebase ID token>` bằng Firebase Admin
  `verifyIdToken`. `/health` là endpoint công khai, không yêu cầu đăng nhập.
- **Firebase Realtime Database rules:** root mặc định từ chối đọc/ghi. Client chỉ
  được đọc dữ liệu ao, latest, history, alerts và profile theo UID/`ownerId`; rules
  không cấp quyền ghi cho Firebase client. API dùng Firebase Admin để ghi dữ liệu
  phía server.
- **Quyền sở hữu ao (`ownPond`):** các endpoint lồng dưới `/ponds/:pondId` xác minh
  ao tồn tại và `ownerId === req.user.uid`; upload ảnh ao cũng kiểm tra quyền sở
  hữu. Danh sách ao lọc theo UID đã xác thực.
- **Điều khiển và giới hạn tốc độ:** `POST /ponds/:pondId/control` là endpoint API
  dùng để gửi lệnh; body chỉ chấp nhận `device` thuộc `pump|aerator|feeder` cùng
  `state` boolean, hoặc `mode` thuộc `auto|manual`. Payload sai trả HTTP 400 với
  thông báo tiếng Việt; ao offline trả HTTP 409. Rate limit là 30 request/phút theo
  Firebase UID.
- **MQTT:** API có thể đọc `MQTT_USERNAME`/`MQTT_PASSWORD`; firmware có
  `MQTT_USER`/`MQTT_PASS`. Mosquitto mẫu tắt anonymous và yêu cầu password file,
  đồng thời giới hạn topic theo ACL.

### Hạn chế còn lại

1. Rate limit dùng bộ nhớ mặc định của `express-rate-limit`: bộ đếm không dùng
   chung giữa nhiều instance API và mất khi process khởi động lại.
2. `verifyIdToken` hiện không bật kiểm tra thu hồi token (`checkRevoked`); `/health`
   cố ý công khai.
3. MQTT username/password là tùy chọn trong API và firmware; cấu hình firmware và
   app hiện có mặc định trỏ tới HiveMQ công khai. MQTT app không cấu hình
   credentials; fallback WebSocket dùng `ws://` không mã hóa. Prefix/topic dùng
   chung không thay thế xác thực và ACL.
4. Mosquitto mẫu chỉ mở MQTT TCP `1883`, không cấu hình TLS hay WebSocket listener.
   ACL mẫu chỉ có hai user `api` và `esp32`, chưa có user cho app.
5. CORS của API hiện dùng cấu hình mở `cors()` mặc định; cần giới hạn origin khi
   triển khai production nếu phù hợp với kiến trúc client.
6. Gửi push là best-effort qua Expo Push API; code chỉ lưu token và gửi request,
   không theo dõi receipt để xác nhận thông báo đã tới thiết bị. Việc nhận push còn
   phụ thuộc quyền notification và cấu hình build/device.

## 3. Kiểm thử

Các kịch bản dưới đây cần chạy trên môi trường có Firebase, API, broker và firmware/
Wokwi phù hợp. Hãy điền **Kết quả thực tế** và **Ảnh/Log** sau khi thực hiện.

| Kịch bản | Cách thực hiện | Kết quả mong đợi | Kết quả thực tế | Ảnh/Log |
|---|---|---|---|---|
| Đăng ký/đăng nhập | Tạo tài khoản email/password trong app, đăng xuất rồi đăng nhập lại bằng tài khoản đó. | Firebase Auth tạo/xác thực tài khoản; app vào màn danh sách ao và gửi ID token khi gọi API. |  |  |
| Tạo ao | Đăng nhập, tạo ao với tên và `pondId` duy nhất khớp `POND_ID` firmware; API và MQTT đang kết nối. | API trả thành công; ao thuộc UID hiện tại, xuất hiện trong danh sách và payload ngưỡng ban đầu được publish retained. Giá trị `null` trong payload không ghi đè các ngưỡng mặc định đã biên dịch trong firmware. |  |  |
| Cập nhật số liệu | Chạy firmware/Wokwi và phát payload hợp lệ lên `.../sensors`; quan sát app và Firebase. | API cập nhật `pondsLatest`; app nhận dữ liệu realtime; `sensorHistory` ghi theo chu kỳ cấu hình, mặc định 60 giây. |  |  |
| Cảnh báo pH | Đặt ngưỡng pH hợp lệ; gửi số liệu bình thường trước, sau đó gửi pH thấp hơn `phMin` hoặc cao hơn `phMax`. | Khi trạng thái chuyển ngưỡng, API tạo alert; nếu user có Expo push token và thiết bị cho phép notification, API gửi yêu cầu push. |  |  |
| Cảnh báo DO | Đặt ngưỡng DO; gửi số liệu bình thường trước, sau đó gửi DO ngoài khoảng `doMin`–`doMax`. | Khi trạng thái DO chuyển sang thấp/cao, API tạo alert và thử gửi push theo token đã đăng ký. |  |  |
| Bơm theo độ đục | Đưa firmware về `auto`; tăng độ đục vượt `turbidityMax` (mặc định 70%), rồi giảm thấp hơn `turbidityMax - 20` (mặc định dưới 50%). | Firmware bật bơm khi vượt ngưỡng tối đa và tắt khi xuống thấp hơn ngưỡng tắt; trạng thái được gửi lại qua `sensors`. |  |  |
| Điều khiển thủ công | Khi ao online, bật/tắt bơm hoặc sục khí từ màn chi tiết; quan sát request API và trạng thái MQTT mới. | API nhận lệnh hợp lệ và trả HTTP 202; lệnh điều khiển bơm/sục khí đưa firmware về manual; UI chờ dữ liệu realtime xác nhận, hoặc báo timeout nếu không có phản hồi. |  |  |
| Cho ăn | Khi ao online, bấm “Cho ăn ngay” trong chi tiết ao hoặc màn lịch cho ăn. | Lệnh `feeder:1` được gửi qua API; backend ghi feeding log nguồn manual; firmware tự tắt feeder sau 5 giây. |  |  |
| Mất mạng | Ngắt kết nối MQTT/Wi-Fi đột ngột ở ESP32; sau đó kết nối lại. | Broker phát Last Will `offline`; API cập nhật trạng thái và tạo alert khi có chuyển trạng thái; khi kết nối lại, firmware publish `online`. |  |  |
| Lịch sử/CSV | Chọn khoảng thời gian có dữ liệu ở màn lịch sử, tải CSV và mở chức năng chia sẻ hệ thống. | API trả dữ liệu trong khoảng tối đa 31 ngày; CSV chứa thời gian và các trường cảm biến; app mở share sheet nếu nền tảng hỗ trợ. |  |  |
| Đánh dấu đã đọc | Mở danh sách cảnh báo và đánh dấu một cảnh báo hoặc tất cả là đã đọc. | API cập nhật `read: true`; cảnh báo không còn được tính là chưa đọc trong lần tải/đồng bộ tiếp theo. |  |  |
| Lịch cho ăn | Tạo lịch có giờ, ngày trong tuần và bật lịch; chờ tới phút đã cấu hình khi ao online. | Scheduler kiểm tra mỗi 20 giây theo timezone cấu hình (mặc định `Asia/Ho_Chi_Minh`), gửi feeder và ghi log nguồn schedule khi điều kiện chạy thỏa mãn. |  |  |

Kiểm thử tự động hiện có ở `aqua-api/tests/`: `sanitize()`, kiểm tra body control
và middleware `ownPond`. Chạy bằng `npm test` trong thư mục `aqua-api`. Đây là test
đơn vị/middleware, không thay thế các kịch bản tích hợp ở bảng trên.

## 4. Tính năng có trong code cần bổ sung vào báo cáo

- **Push notification:** app đăng ký Expo Push Token sau khi có user, gửi token lên
  API; API gửi thông báo khi có chuyển trạng thái cảm biến hoặc thiết bị.
- **Quên mật khẩu:** màn đăng nhập gọi Firebase Auth `sendPasswordResetEmail`.
- **Ảnh đại diện ao:** app chọn ảnh, API xác thực user và quyền sở hữu ao, giới hạn
  upload một ảnh tối đa 5 MB rồi gửi lên Cloudinary; app dùng ảnh mặc định nếu
  chưa có ảnh hoặc tải ảnh lỗi.
- **Phân trang danh sách ao:** app có lọc/tìm kiếm/sắp xếp và phân trang; kích thước
  trang chọn được từ 1 đến 1000.
- **Đồng bộ ngưỡng xuống ESP32:** ngưỡng được kiểm tra và lưu qua API, sau đó
  publish retained lên `.../config`; firmware áp dụng cấu hình khi nhận MQTT và
  dùng giá trị mặc định nếu cấu hình retained bị xóa.
