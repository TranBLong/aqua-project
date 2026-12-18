# Aqua API – Smart Aquaculture

Backend Express nối firmware MQTT với Firebase Realtime Database và app Expo. Báo
cáo kiến trúc, ma trận topic, giới hạn bảo mật và kịch bản demo:
[`docs/BAO_CAO_BO_SUNG.md`](../docs/BAO_CAO_BO_SUNG.md).

## Chức năng và luồng dữ liệu

- Nhận `sensors`/`status` từ MQTT; cập nhật `pondsLatest`, ghi `sensorHistory`
  mặc định mỗi 60 giây và xử lý chuyển trạng thái cảnh báo.
- Phát cảnh báo khi chỉ số vượt ngưỡng, khi thiết bị offline/online; gửi yêu cầu
  push qua Expo nếu user có token.
- REST API quản lý ao, latest/history/CSV, điều khiển thiết bị, cảnh báo, ngưỡng,
  lịch và nhật ký cho ăn, hồ sơ user, upload ảnh.
- App subscribe MQTT WebSocket cho `sensors`/`status`, đồng thời đọc latest/alerts
  theo quyền Firebase. Lệnh điều khiển đi qua REST `POST /ponds/:pondId/control`.
- Khi đổi ngưỡng, API lưu vào Firebase và publish retained JSON trên `config`;
  firmware nhận để cập nhật ngưỡng đang dùng.

## Cài đặt và chạy local

```bash
cd aqua-api
npm install
copy .env.example .env
npm run dev
```

Điền Firebase Realtime Database URL, service account qua
`FIREBASE_SERVICE_ACCOUNT_PATH` (local) hoặc `FIREBASE_SERVICE_ACCOUNT_JSON`
(deployment), và `MQTT_PREFIX`. Bật Firebase Authentication Email/Password; áp dụng
`database.rules.json` cho Realtime Database. `MQTT_PREFIX` phải trùng
`TOPIC_PREFIX` trong `firmware/sketch.ino`.

Kiểm tra health:

```bash
curl http://localhost:3000/health
```

`/health` công khai và trả `ok`, trạng thái kết nối MQTT, uptime cùng mức sử dụng
bộ nhớ. Endpoint này chỉ báo tình trạng process/kết nối broker, không kiểm tra
Firebase hay trạng thái ESP32.

## Mosquitto cục bộ

`mosquitto/` cung cấp cấu hình TCP listener `1883`, `allow_anonymous false`, password
file và ACL mẫu. ACL mẫu dùng prefix `aqua/lq-7f3a`; sửa prefix trước khi chạy nếu
`MQTT_PREFIX`/`TOPIC_PREFIX` khác.

Từ `aqua-api`, tạo user và khởi động broker:

```bash
docker compose -f mosquitto/docker-compose.yml run --rm --entrypoint mosquitto_passwd mosquitto -c /mosquitto/data/password_file api
docker compose -f mosquitto/docker-compose.yml run --rm --entrypoint mosquitto_passwd mosquitto /mosquitto/data/password_file esp32
docker compose -f mosquitto/docker-compose.yml up -d
```

Lệnh đầu tạo file password cho `api`; lệnh sau thêm user `esp32`. API dùng
`MQTT_USERNAME`/`MQTT_PASSWORD`; firmware dùng `MQTT_USER`/`MQTT_PASS`. Với API
chạy cùng máy, đặt `MQTT_URL=mqtt://localhost:1883`. ESP32/Wokwi cần địa chỉ broker
có thể truy cập được.

ACL mẫu chỉ cho API đọc `sensors/status` và ghi `control/config`; ESP32 được ghi
`sensors/status` và đọc `control/config`. Broker mẫu chưa bật TLS hoặc WebSocket.
App hiện kết nối HiveMQ qua WebSocket không credentials nên không thể dùng nguyên
cấu hình Mosquitto này để subscribe MQTT; cần broker WebSocket và user/ACL tương
ứng nếu muốn chuyển app sang broker riêng.

## API

Tất cả route trừ `/health` cần `Authorization: Bearer <Firebase ID token>`. Các
route dưới `/ponds/:pondId` kiểm tra quyền sở hữu ao.

| Method | Path | Mô tả |
|---|---|---|
| GET | `/health` | Health API, trạng thái MQTT, uptime và memory |
| GET / PUT | `/users/me` | Đọc / cập nhật hồ sơ |
| PUT / DELETE | `/users/me/push-token` | Lưu / xóa Expo push token |
| GET / POST | `/ponds` | Liệt kê ao của user / tạo ao |
| GET / PUT / DELETE | `/ponds/:pondId` | Đọc / sửa / xóa ao |
| GET | `/ponds/:pondId/latest` | Số liệu mới nhất |
| GET | `/ponds/:pondId/history?from&to&interval&limit` | Lịch sử, timestamp ms; tối đa 31 ngày |
| GET | `/ponds/:pondId/history/export` | Xuất CSV |
| GET | `/ponds/:pondId/devices` | Trạng thái thiết bị |
| POST | `/ponds/:pondId/control` | Gửi lệnh hợp lệ; 30 request/phút/Firebase UID |
| GET | `/ponds/:pondId/alerts?limit&unread=true` | Đọc danh sách cảnh báo |
| PATCH | `/ponds/:pondId/alerts/:alertId/read` | Đánh dấu đã đọc |
| POST | `/ponds/:pondId/alerts/read-all` | Đánh dấu tất cả đã đọc |
| GET / PUT | `/ponds/:pondId/thresholds` | Đọc / lưu ngưỡng, đồng bộ MQTT config |
| GET / POST | `/ponds/:pondId/schedules` | Đọc / tạo lịch cho ăn |
| PUT / DELETE | `/ponds/:pondId/schedules/:scheduleId` | Sửa / xóa lịch |
| GET | `/ponds/:pondId/feeding-logs` | Nhật ký cho ăn |
| POST | `/upload/ponds/:pondId/photo` | Upload ảnh ao, tối đa 5 MB |

Body điều khiển thiết bị: `{"device":"pump","state":true}` với `device` là
`pump|aerator|feeder`, `state` phải boolean; hoặc `{"mode":"auto"}` với mode
`auto|manual`. Ao offline trả HTTP 409. Lịch dùng `days` từ 0 (Chủ nhật) đến 6;
mỗi ao tối đa 20 lịch và giờ ở dạng `HH:mm`.

## Kiểm thử

```bash
npm test
```

Jest/Supertest cover `sanitize()`, validation body điều khiển và middleware
`ownPond` với Firebase mock. Các kịch bản end-to-end cần Firebase/broker/firmware
được mô tả trong báo cáo bổ sung.

## Triển khai và giới hạn vận hành

- Render: working directory `aqua-api`; build/install `npm install`, start
  `node src/index.js`. Cấu hình `MQTT_PREFIX`, `FIREBASE_DATABASE_URL`,
  service-account JSON/path, `TIMEZONE` và credentials MQTT nếu broker yêu cầu.
- Scheduler chạy trong process, kiểm tra lịch mỗi 20 giây; dọn lịch sử sensor cũ
  hơn 30 ngày khi khởi động và mỗi ngày. Nếu process ngủ/dừng, MQTT subscriber và
  scheduler cũng dừng.
- Rate limit dùng memory store mặc định, không chia sẻ giữa nhiều instance và reset
  khi process restart.
- MQTT auth trong API là tùy chọn; không dùng broker public cho dữ liệu cần riêng
  tư. CORS hiện mở theo mặc định. Xem các hạn chế bảo mật chi tiết trong báo cáo.

## Cấu trúc dữ liệu Firebase

```text
ponds/{pondId}                ownerId, name, location, species, area, thresholds
pondsLatest/{pondId}          cảm biến, trạng thái thiết bị, mode, online, ts
sensorHistory/{pondId}/{id}   ts, temp, hum, ph, do, turbidity
alerts/{pondId}/{id}          loại, trạng thái, giá trị, message, ts, read
alertState/{pondId}           trạng thái trước để phát hiện chuyển trạng thái
schedules/{pondId}/{id}       time, days[], enabled, label
feedingLogs/{pondId}/{id}     ts, source(manual|schedule), by
users/{uid}                   displayName, phone, expoPushToken
```
