# HỢP ĐỒNG GIAO TIẾP API (API CONTRACT & INTEGRATION SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI ÁP DỤNG: BACKEND (NESTJS) ⟷ WEB ADMIN & WEB PORTAL / KIOSK (REACTJS)

> [!IMPORTANT]
> Tài liệu này là "hợp đồng kỹ thuật" ràng buộc chuẩn giao tiếp giữa Backend và ứng dụng Web (Web Quản trị, Web Nhân viên & Web Kiosk). Mọi thay đổi về cấu trúc JSON Response, Header hoặc Mã lỗi bắt buộc phải cập nhật tại tài liệu này trước khi lập trình.

---

## 1. QUY CHUẨN KẾT NỐI & HEADERS CHUNG

- **Base URL:** `/api/v1`
- **Định dạng dữ liệu:** `application/json; charset=utf-8`
- **Bắt buộc trên mọi Private Request:**
  ```http
  Authorization: Bearer <ACCESS_TOKEN>
  X-Correlation-Id: <UUID_TỰ_SINH_THEO_MỖI_REQUEST>
  ```
- **Thời gian (Timestamp):** Định dạng chuẩn **ISO 8601 UTC** (Ví dụ: `2026-10-17T14:30:00.000Z`).

---

## 2. QUY CHUẨN CẤU TRÚC PHẢN HỒI (STANDARD RESPONSE ENVELOPE)

### 2.1. Phản hồi Thành công (Success Response)
Áp dụng cho HTTP Status: `200 OK`, `201 Created`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Thao tác thành công",
  "data": { ... },
  "meta": {
    "page": 1,
    "limit": 10,
    "total": 150,
    "totalPages": 15,
    "hasNextPage": true
  }
}
```
*(Trường `meta` chỉ xuất hiện trong API danh sách phân trang).*

### 2.2. Phản hồi Thất bại (Error Response)
Áp dụng cho HTTP Status: `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `404 Not Found`, `409 Conflict`, `429 Too Many Requests`, `500 Server Error`:

```json
{
  "success": false,
  "statusCode": 400,
  "errorCode": "ERR_SHIFT_OVERLAP",
  "message": "Nhân viên đã được xếp ca trong khung giờ này.",
  "errors": [
    "Ca làm việc từ 08:00 đến 12:00 bị xung đột với Ca hiện tại (10:00 - 14:00)"
  ],
  "timestamp": "2026-10-17T14:30:00.000Z"
}
```

---

## 3. TỪ ĐIỂN MÃ LỖI TẬP TRUNG (ERROR CODES DICTIONARY)

| Mã lỗi (`errorCode`) | HTTP Status | Ý nghĩa nghiệp vụ |
| :--- | :--- | :--- |
| **`ERR_UNAUTHORIZED`** | `401` | Token không hợp lệ, hết hạn hoặc bị thu hồi. |
| **`ERR_TOKEN_EXPIRED`** | `401` | Access Token hết hạn, yêu cầu dùng Refresh Token. |
| **`ERR_FORBIDDEN_ROLE`** | `403` | User không có quyền thực hiện hành động trên Chi nhánh này. |
| **`ERR_TENANT_NOT_FOUND`** | `404` | Không tìm thấy thông tin tổ chức/công ty. |
| **`ERR_EMPLOYEE_NOT_ACTIVE`**| `400` | Nhân viên đang bị đình chỉ hoặc đã nghỉ việc. |
| **`ERR_CUTOFF_TIME_PASSED`** | `400` | Đã quá hạn chốt nộp lịch rảnh hàng tuần. |
| **`ERR_SHIFT_OVERLAP`** | `409` | Khung giờ xếp ca bị trùng lặp với ca đã có. |
| **`ERR_SHIFT_REST_PERIOD`** | `400` | Thời gian nghỉ giữa 2 ca liên tiếp của nhân viên chưa đủ 8 tiếng. |
| **`ERR_SHIFT_MAX_CAPACITY`** | `409` | Ca làm việc đã đủ số lượng nhân sự tối đa (`max_employees`). |
| **`ERR_FACE_NOT_MATCHED`** | `404` | Không tìm thấy nhân viên khớp với vector khuôn mặt gửi lên. |
| **`ERR_FACE_LIVENESS_FAILED`**| `400` | Phát hiện ảnh giả mạo (thất bại khi kiểm tra cử động sống). |
| **`ERR_IDEMPOTENCY_DUPLICATE`**| `409` | Request bị trùng lặp khóa định danh `idempotency_key`. |
| **`ERR_TOO_MANY_REQUESTS`** | `429` | Quá giới hạn lượt gọi (Rate-limit) hoặc nhập sai mã PIN quá 5 lần. |
| **`ERR_PERIOD_LOCKED`** | `403` | Kỳ công/lương này đã bị khóa sổ, cấm sửa đổi. |

---

## 4. CƠ CHẾ XÁC THỰC & ĐIỀU HÀNH PHIÊN (AUTH & TOKEN ROTATION)

1. **Access Token:**
   - Thời hạn: **15 phút**.
   - Payload chứa: `userId`, `tenantId`, `branchRoles` (Mảng các role ở từng chi nhánh).
2. **Refresh Token Rotation:**
   - Thời hạn: **7 ngày**.
   - Lưu trữ băm (SHA-256) trong Redis theo từng phiên đăng nhập; thu hồi tức thì qua `users.auth_version`.
   - Mỗi lần gọi `POST /api/v1/auth/refresh-token`, cả Access Token và Refresh Token **đều được cấp mới đồng thời**.
   - Nếu phát hiện Refresh Token cũ bị tái sử dụng (Token Reuse Attack) ➔ Thu hồi toàn bộ phiên đăng nhập của User trên mọi thiết bị.

---

## 5. KHẾ ƯỚC DỮ LIỆU SINH TRẮC HỌC & CHẤM CÔNG (BIOMETRICS API CONTRACT)

### 5.1. Đăng ký Mẫu Khuôn Mặt (Enrollment API)
- **Endpoint:** `POST /api/v1/biometrics/enroll`
- **Request Payload:**
```json
{
  "employeeId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "angleLabel": "front",
  "modelVersion": "mobilefacenet_v1",
  "descriptor": [0.0123, -0.0456, 0.0891, "... mảng 512 số float ..."]
}
```

### 5.2. Chấm Công Bằng Khuôn Mặt Trực Tuyến (Online Verification API)
- **Endpoint:** `POST /api/v1/attendance/verify-face`
- **Request Payload:**
```json
{
  "kioskId": "kiosk-uuid-123",
  "idempotencyKey": "unique-kiosk-event-uuid-999",
  "descriptor": [0.0123, -0.0456, 0.0891, "... mảng 512 số float ..."],
  "location": { "latitude": 21.0285, "longitude": 105.8542 }
}
```

### 5.3. Đồng Bộ Chấm Công Ngoại Tuyến (Offline-First Batch Sync API)
- **Endpoint:** `POST /api/v1/attendance/sync-offline-batch`
- **Request Payload:**
```json
{
  "kioskId": "kiosk-uuid-123",
  "events": [
    {
      "employeeId": "emp-uuid-1",
      "method": "face_id",
      "idempotencyKey": "offline-uuid-1",
      "deviceSequence": 101,
      "occurredAt": "2026-10-17T07:55:00.000Z"
    },
    {
      "employeeId": "emp-uuid-2",
      "method": "pin_fallback",
      "idempotencyKey": "offline-uuid-2",
      "deviceSequence": 102,
      "occurredAt": "2026-10-17T07:58:12.000Z"
    }
  ]
}
```

---

## 6. DANH MỤC CÁC ENDPOINTS CỐT LÕI (RESTFUL ROUTE MAP)

### Phân hệ Xác thực & Quản trị
- `POST /api/v1/auth/login`: Đăng nhập (Email + Password)
- `POST /api/v1/auth/google`: Đăng nhập bằng Google ID Token (chỉ cho tài khoản đã được cấp sẵn)
- `POST /api/v1/auth/refresh-token`: Cấp mới bộ đôi Token
- `POST /api/v1/auth/logout`: Đăng xuất thu hồi session hiện tại
- `GET /api/v1/auth/me`: Lấy hồ sơ tài khoản đang đăng nhập kèm thông tin nhân sự & quyền chi nhánh
- `PATCH /api/v1/auth/change-password`: Tự thay đổi mật khẩu cá nhân (thu hồi phiên trên thiết bị khác & cấp cặp Token mới)

### Phân hệ Tổ chức & Nhân sự
- `GET /api/v1/tenants/settings`: Lấy cấu hình ngưỡng nhận diện và cutoff time
- `PATCH /api/v1/tenants/settings`: Cập nhật cấu hình ngưỡng nhận diện (chỉ owner)
- `GET /api/v1/tenants/holidays`: Danh sách ngày nghỉ lễ của công ty / chi nhánh (lọc theo năm, chi nhánh)
- `POST /api/v1/tenants/holidays`: Thiết lập ngày nghỉ lễ & hệ số nhân lương lễ (chỉ owner)
- `PATCH /api/v1/tenants/holidays/:holidayId`: Cập nhật thông tin ngày nghỉ lễ (chỉ owner)
- `DELETE /api/v1/tenants/holidays/:holidayId`: Xóa ngày nghỉ lễ (chỉ owner)
- `GET /api/v1/branches`: Lấy danh sách chi nhánh
- `POST /api/v1/branches`: Tạo chi nhánh (chỉ owner)
- `GET /api/v1/branches/:branchId`: Chi tiết chi nhánh kèm phòng ban
- `PATCH /api/v1/branches/:branchId`: Cập nhật chi nhánh và giờ chốt lịch rảnh
- `DELETE /api/v1/branches/:branchId`: Đóng cửa chi nhánh (xóa mềm, chỉ owner)
- `GET /api/v1/branches/:branchId/departments`: Danh sách phòng ban của chi nhánh
- `POST /api/v1/branches/:branchId/departments`: Tạo phòng ban
- `PATCH /api/v1/branches/:branchId/departments/:departmentId`: Cập nhật tên / mã phòng ban
- `DELETE /api/v1/branches/:branchId/departments/:departmentId`: Xóa phòng ban chưa gắn nhân sự
- `GET /api/v1/employees`: Danh sách nhân viên (phân trang, lọc theo phòng ban)
- `POST /api/v1/employees`: Thêm hồ sơ nhân viên mới
- `GET /api/v1/employees/:employeeId`: Chi tiết hồ sơ nhân viên
- `PATCH /api/v1/employees/:employeeId`: Cập nhật thông tin cá nhân & phòng ban
- `PATCH /api/v1/employees/:employeeId/status`: Thay đổi trạng thái nhân sự (active / suspended / terminated)
- `GET /api/v1/employees/:employeeId/compensations`: Xem lịch sử lương & hợp đồng
- `POST /api/v1/employees/:employeeId/compensations`: Thêm mức lương / hợp đồng mới
- `POST /api/v1/employees/:employeeId/account`: Cấp tài khoản đăng nhập cho nhân sự
- `PATCH /api/v1/employees/:employeeId/account`: Cập nhật vai trò chi nhánh / đặt lại mật khẩu
- `PATCH /api/v1/employees/:employeeId/transfer`: Điều chuyển chi nhánh (chỉ owner)
- `DELETE /api/v1/employees/:employeeId`: Lưu trữ / xóa mềm hồ sơ đã nghỉ việc (chỉ owner)

### Phân hệ Sinh trắc học & Thiết bị Kiosk
- `POST /api/v1/biometrics/consents`: Ghi nhận đồng thuận thu thập dữ liệu sinh trắc học
- `POST /api/v1/biometrics/enroll`: Đăng ký mẫu vector khuôn mặt 512 chiều
- `GET /api/v1/biometrics/employees/:employeeId`: Xem trạng thái mẫu khuôn mặt đã đăng ký
- `DELETE /api/v1/biometrics/employees/:employeeId`: Thu hồi & xóa vật lý dữ liệu khuôn mặt (GDPR)
- `POST /api/v1/biometrics/verify-face`: Đối sánh vector khuôn mặt từ Kiosk (`X-Kiosk-Key`)
- `POST /api/v1/kiosks/pairing-tokens`: Tạo mã ghép đôi Kiosk 6 chữ số
- `POST /api/v1/kiosks/pair`: Ghép đôi thiết bị Kiosk nhận `apiKey`
- `POST /api/v1/kiosks/heartbeat`: Kiosk gửi tín hiệu sống & đồng bộ cấu hình
- `GET /api/v1/kiosks`: Danh sách thiết bị Kiosk
- `PATCH /api/v1/kiosks/:kioskId/status`: Tạm khóa / mở khóa thiết bị Kiosk
- `DELETE /api/v1/kiosks/:kioskId`: Gỡ bỏ / xóa mềm thiết bị Kiosk

### Phân hệ Phân Ca & Xoay Ca
- `GET /api/v1/shifts/templates`: Danh sách các khung ca
- `POST /api/v1/shifts/templates`: Tạo khung ca mẫu mới
- `PATCH /api/v1/shifts/templates/:templateId`: Cập nhật khung ca mẫu
- `DELETE /api/v1/shifts/templates/:templateId`: Xóa mềm khung ca mẫu
- `POST /api/v1/shifts/availabilities`: Nhân viên nộp lịch rảnh trong tuần
- `GET /api/v1/shifts/availabilities`: Xem lịch rảnh theo khoảng ngày
- `DELETE /api/v1/shifts/availabilities/:availabilityId`: Xóa khung lịch rảnh
- `GET /api/v1/shifts/calendar`: Lấy ma trận ca theo tuần/tháng (vẽ FullCalendar trên Web)
- `POST /api/v1/shifts`: Xếp ca thủ công
- `POST /api/v1/shifts/auto-generate`: Thuật toán chạy xếp ca tự động (hỗ trợ `dryRun`)
- `PATCH /api/v1/shifts/publish`: Công bố hàng loạt các ca nháp (`draft` ➔ `published`)
- `PATCH /api/v1/shifts/:shiftId/confirm`: Nhân viên xác nhận ca làm việc
- `PATCH /api/v1/shifts/:shiftId/cancel`: Hủy ca làm việc
- `GET /api/v1/shifts/swap-requests`: Danh sách yêu cầu đổi ca / nhường ca
- `POST /api/v1/shifts/swap-requests`: Nhân viên tạo yêu cầu đổi ca
- `PATCH /api/v1/shifts/swap-requests/:id/peer-respond`: Đồng nghiệp đồng ý / từ chối đổi ca
- `PATCH /api/v1/shifts/swap-requests/:id/approve`: Quản lý duyệt đổi ca
- `PATCH /api/v1/shifts/swap-requests/:id/cancel`: Người gửi hủy yêu cầu đổi ca
- `GET /api/v1/shifts/branch-supports`: Danh sách phiếu mượn nhân sự liên chi nhánh
- `POST /api/v1/shifts/branch-supports`: Gửi phiếu đề nghị mượn nhân sự liên chi nhánh
- `PATCH /api/v1/shifts/branch-supports/:id/resolve`: Duyệt cử nhân sự sang chi nhánh bạn hỗ trợ

### Phân hệ Chấm công & Báo cáo
- `POST /api/v1/attendance/verify-face`: Quẹt mặt chấm công trực tuyến tại Kiosk (`X-Kiosk-Key`)
- `POST /api/v1/attendance/evidence-upload-url`: Cấp Presigned URL tải ảnh minh chứng từ Kiosk lên Cloudflare R2 (`X-Kiosk-Key`)
- `POST /api/v1/attendance/fallback-codes`: Cấp mã PIN / QR dự phòng một lần (hạn 5 phút)
- `POST /api/v1/attendance/fallback-code`: Chấm công bằng mã PIN / QR dự phòng tại Kiosk (`X-Kiosk-Key`)
- `POST /api/v1/attendance/sync-offline-batch`: Đồng bộ lô chấm công khi Kiosk có mạng trở lại (`X-Kiosk-Key`)
- `GET /api/v1/attendance/events`: Tra cứu nhật ký sự kiện chấm công gốc (Append-Only)
- `GET /api/v1/attendance/daily-summaries`: Bảng tổng hợp công theo ngày
- `GET /api/v1/attendance/daily-summaries/:summaryId`: Chi tiết dòng công kèm timeline sự kiện & lịch sử điều chỉnh
- `POST /api/v1/attendance/adjustments`: Quản lý điều chỉnh sửa công cho nhân viên (lưu before/after snapshot)
- `GET /api/v1/attendance/period-locks`: Danh sách các kỳ công (`YYYY-MM`) đã khóa sổ theo chi nhánh
- `POST /api/v1/attendance/period-locks`: Khóa sổ kỳ công (`YYYY-MM`) của chi nhánh
- `DELETE /api/v1/attendance/period-locks/:lockId`: Mở khóa kỳ công khẩn cấp (chỉ `owner`)

### Phân hệ Nghỉ phép
- `GET /api/v1/leave/balances`: Xem quỹ phép năm (bản thân / theo chi nhánh)
- `PUT /api/v1/leave/balances/:employeeId/:year`: Thiết lập tổng số ngày phép được cấp trong năm (`owner`, `manager`)
- `POST /api/v1/leave/requests`: Nộp đơn nghỉ phép (tự nộp hoặc Quản lý nộp hộ)
- `GET /api/v1/leave/requests`: Danh sách đơn nghỉ phép (phân trang, lọc trạng thái / loại / khoảng ngày)
- `GET /api/v1/leave/requests/:id`: Chi tiết đơn kèm danh sách ca bị trùng
- `PATCH /api/v1/leave/requests/:id/review`: Quản lý duyệt / từ chối đơn
- `PATCH /api/v1/leave/requests/:id/cancel`: Nhân viên rút đơn đang chờ / Quản lý thu hồi đơn đã duyệt

### Phân hệ Tính lương & Khóa sổ Tài chính
- `GET /api/v1/payroll/policies`: Danh sách chính sách tham số tính lương & cấu hình hiệu lực (`owner`, `accountant`)
- `POST /api/v1/payroll/policies`: Thiết lập chính sách tham số tính lương mới theo ngày hiệu lực (chỉ `owner`)
- `POST /api/v1/payroll/generate`: Chạy tính / tính lại bảng lương nháp theo chi nhánh và kỳ `YYYY-MM` (`owner`, `accountant`)
- `GET /api/v1/payroll/records`: Danh sách phiếu lương theo kỳ (`owner`/`accountant` theo chi nhánh; cá nhân xem phiếu đã `reviewed`/`locked`)
- `GET /api/v1/payroll/records/:recordId`: Chi tiết phiếu lương kèm toàn bộ các dòng khoản mục `lineItems`
- `POST /api/v1/payroll/records/:recordId/line-items`: Thêm khoản mục lương thủ công (thưởng, phụ cấp, tip, hoa hồng, phạt) vào bản nháp
- `DELETE /api/v1/payroll/records/:recordId/line-items/:itemId`: Xóa khoản mục lương thủ công khỏi bản nháp
- `PATCH /api/v1/payroll/submit-review`: Kế toán gửi trình duyệt bảng lương kỳ (`draft` ➔ `pending_review`)
- `PATCH /api/v1/payroll/review`: Chủ sở hữu phê duyệt hoặc trả lại bảng lương kỳ (`pending_review` ➔ `reviewed` / `draft`)
- `PATCH /api/v1/payroll/lock`: Chủ sở hữu chốt khóa cứng vĩnh viễn bảng lương, kỳ công và đơn nghỉ phép (`reviewed` ➔ `locked`)

### Phân hệ Thông báo & Kênh Thời gian thực (Socket.IO)
- `WS /notifications` (`auth: { token: <ACCESS_TOKEN> }`): Kênh WebSocket đẩy thông báo thời gian thực (`notification:connected`, `notification:new`, `notification:unread_count`)
- `GET /api/v1/notifications`: Danh sách hộp thư thông báo cá nhân (phân trang, lọc `unreadOnly`, `type`)
- `GET /api/v1/notifications/unread-count`: Đếm nhanh số thông báo chưa đọc trên biểu tượng quả chuông
- `PATCH /api/v1/notifications/read-all`: Đánh dấu toàn bộ thông báo của bản thân là đã đọc
- `PATCH /api/v1/notifications/:notificationId/read`: Đánh dấu 1 thông báo là đã đọc

### Phân hệ Nhật ký Kiểm toán Hệ thống (Audit Trail — Chỉ `owner`)
- `GET /api/v1/audit-logs`: Tra cứu nhật ký kiểm toán toàn công ty (phân trang, lọc theo `actorId`, `targetTable`, `targetId`, `action`, khoảng ngày)
- `GET /api/v1/audit-logs/targets/:targetTable/:targetId`: Xem dòng thời gian lịch sử thay đổi của 1 bản ghi cụ thể (nhân sự, phiếu lương, chi nhánh...)
- `GET /api/v1/audit-logs/:auditLogId`: Chi tiết 1 bản ghi kiểm toán kèm `oldValues` và `newValues` đầy đủ
