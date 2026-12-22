# ĐẶC TẢ PHÂN HỆ 9: THÔNG BÁO HỆ THỐNG & KÊNH THỜI GIAN THỰC (NOTIFICATION & REAL-TIME GATEWAY SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/notification/` ⟷ WEB ADMIN & WEB PORTAL NHÂN VIÊN (REACTJS + SOCKET.IO)

> [!IMPORTANT]
> Phân hệ này đảm nhiệm việc **lưu trữ hộp thư thông báo cá nhân** và **đẩy tín hiệu thời gian thực (Real-time Push qua WebSocket / Socket.IO)** tới trình duyệt Web Admin và Cổng Web Nhân viên ngay khi có sự kiện nghiệp vụ quan trọng xảy ra ở các phân hệ trước (công bố lịch ca, lời mời đổi ca, duyệt nghỉ phép, điều chỉnh công, phát hành phiếu lương).
> Thiết kế tuân thủ nghiêm ngặt `TECH_RULES.md` (Mục 1.1 SRP, Mục 2.2 Chống phụ thuộc vòng bằng hàng đợi `BullMQ`, Mục 3.1 Cô lập Tenant, Mục 3.4 Fail-Closed) và đối chiếu trực tiếp với `backend/prisma/schema.prisma` (dòng 801–817).

> [!NOTE]
> **Trạng thái hợp đồng API:** Danh mục 4 REST endpoint và giao thức Socket.IO `/notifications` dưới đây đã được đồng bộ chính thức vào `API_CONTRACT.md` Mục 6.

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã | Luồng nghiệp vụ | Giao thức / Endpoint đề xuất | Thành phần phụ trách | Quyền truy cập |
| :--- | :--- | :--- | :--- | :--- |
| **N1** | Kết nối WebSocket Thời gian thực & Xác thực Phiên JWT | Namespace Socket.IO `/notifications` | `NotificationGateway` | Mọi `User` đã đăng nhập (Access Token hợp lệ, phiên còn sống) |
| **N2** | Hàng đợi Bất đồng bộ Ghi & Đẩy Thông báo (`BullMQ`) | Queue `notification` (`dispatch-notification`) | `NotificationService` & `NotificationProcessor` | Nội bộ Backend (không làm chậm giao dịch chính) |
| **N3** | Xem Hộp thư Thông báo & Đếm số chưa đọc | `GET /api/v1/notifications`<br/>`GET /api/v1/notifications/unread-count` | `NotificationController` ➔ `NotificationService` | Mọi role (cô lập tuyệt đối theo `actor.userId` + `tenantId`) |
| **N4** | Đánh dấu Đã đọc (1 thông báo / Tất cả) & Đồng bộ đa tab | `PATCH /api/v1/notifications/read-all`<br/>`PATCH /api/v1/notifications/:id/read` | `NotificationController` ➔ `NotificationService` | Chỉ chính chủ (`notification.userId === actor.userId`) |
| **N5** | Tích hợp Tự động Phát Thông báo từ các Phân hệ Nghiệp vụ | *(Gọi bất đồng bộ từ `shift`, `attendance`, `leave`, `payroll`)* | `NotificationService` | Nội bộ Backend |

---

## 1. KIẾN TRÚC DỮ LIỆU & BẢO MẬT THỜI GIAN THỰC

### 1.1. Mô hình Thực thể (`schema.prisma` dòng 801–817)

```mermaid
erDiagram
    TENANT ||--o{ NOTIFICATION : "cô lập theo doanh nghiệp"
    USER ||--o{ NOTIFICATION : "hộp thư cá nhân (onDelete: Cascade)"

    NOTIFICATION {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK "Tài khoản nhận thông báo"
        string type "Mã sự kiện chuẩn (VarChar 50)"
        string title "Tiêu đề ngắn (VarChar 255)"
        string body "Nội dung hiển thị (VarChar 1000)"
        uuid related_entity_id "nullable — ID ca / đơn phép / bảng công / phiếu lương"
        timestamptz read_at "NULL = chưa đọc"
        timestamptz created_at
    }
```

- **Chỉ mục hiệu năng đã có sẵn:** `@@index([userId, readAt])` giúp truy vấn đếm chuông thông báo chưa đọc (`WHERE user_id = $1 AND read_at IS NULL`) đạt tốc độ dưới `1ms`.
- **Quan hệ `User` vs `Employee`:** Bảng `notifications` gắn với `user_id` (tài khoản đăng nhập Web).
  - Với `Owner` (có `user.id`, `employeeId = null`): vẫn nhận đầy đủ thông báo trình duyệt bảng lương / đơn từ.
  - Với nhân sự chưa được cấp tài khoản đăng nhập Web (`user = null`): hệ thống tự động bỏ qua một cách an toàn khi giải mã danh sách người nhận, không gây lỗi khóa ngoại.

### 1.2. Kiến trúc Bất đồng bộ Không Làm Gãy Giao dịch Chính (`Fault-Isolated Async Dispatch`)

```mermaid
sequenceDiagram
    participant Mod as Phân hệ Nghiệp vụ (Shift / Attendance / Leave / Payroll)
    participant NS as NotificationService
    participant Q as BullMQ Queue (notification)
    participant W as NotificationProcessor (@Processor)
    participant DB as PostgreSQL (notifications)
    participant GW as NotificationGateway (Socket.IO)
    participant Web as Trình duyệt Web (ReactJS)

    Mod->>NS: notifyEmployees / notifyBranchRoles (sau khi commit DB chính)
    NS->>Q: Đẩy job dispatch-notification (try/catch an toàn, không chặn API)
    Q-->>W: Worker nhận job xử lý nền
    W->>DB: INSERT bản ghi vào bảng notifications
    W->>GW: Phát sự kiện tới phòng riêng user:{tenantId}:{userId}
    GW-->>Web: Emit "notification:new" + "notification:unread_count"
```

> [!IMPORTANT]
> **Nguyên tắc Cô lập Lỗi (Fault Isolation):**
> Thông báo là tác vụ phụ trợ (Side-effect sau khi giao dịch nghiệp vụ đã `COMMIT`). Nếu Redis hoặc Socket tạm thời chập chờn, `NotificationService` chỉ ghi `Logger.warn` chứ **tuyệt đối không ném Exception làm hỏng thao tác duyệt phép, đổi ca hay chốt lương của người dùng**.

### 1.3. Bảo mật WebSocket Zero-Trust (`TECH_RULES.md` Mục 3.1 & 3.4)

1. **Xác thực chặt ngay lúc bắt tay (`handleConnection`):**
   - Trình duyệt gửi JWT Access Token qua `socket.handshake.auth.token` (hoặc Header `Authorization: Bearer <token>`).
   - `NotificationGateway` giải mã chữ ký JWT, kiểm tra `payload.type === 'access'`, và gọi **`AuthService.validateSessionAndVersion(userId, sid, ver)`** (kiểm tra phiên trên Redis chưa đăng xuất và `authVersion` chưa bị thu hồi).
   - **Fail-Closed:** Nếu thiếu token, hết hạn hoặc tài khoản vừa bị khóa/đổi mật khẩu ➔ phát sự kiện `notification:error` (`ERR_UNAUTHORIZED`) và **ngắt kết nối lập tức (`client.disconnect(true)`)**.
2. **Cấm Client tự xin vào Room (Server-Enforced Room Binding):**
   - Client không có bất kỳ sự kiện nào để tự chọn `room`.
   - Chỉ Server mới gán socket đã xác thực vào phòng riêng biệt **`user:{tenantId}:{userId}`** — đảm bảo thông báo giữa các công ty (`tenantId`) và giữa các cá nhân không bao giờ rò rỉ chéo.
3. **Bảo vệ Quyền riêng tư trên Màn hình Thông báo Nổi (Toast Privacy):**
   - Với thông báo phát hành lương (`PAYROLL_PUBLISHED`), nội dung `body` **tuyệt đối không hiển thị con số tiền lương thực lĩnh** (chỉ báo *"Phiếu lương kỳ YYYY-MM của bạn đã sẵn sàng"* kèm `relatedEntityId = payrollRecord.id`) để tránh người đứng cạnh màn hình máy tính nhìn lướt thấy thu nhập cá nhân!

---

## 2. TỪ ĐIỂN CÁC LOẠI SỰ KIỆN THÔNG BÁO CHUẨN (`Notification.type`)

| Mã `type` | Phân hệ phát | Thời điểm kích hoạt | Người nhận (`userId`) | `relatedEntityId` |
| :--- | :--- | :--- | :--- | :--- |
| `SHIFT_PUBLISHED` | `shift` | Quản lý công bố lịch ca tuần (`PATCH /shifts/publish`) | Các nhân sự có ca vừa chuyển từ `draft` ➔ `published` | `branchId` |
| `SHIFT_SWAP_REQUESTED` | `shift` | Nhân viên A gửi yêu cầu đổi/nhường ca | Đồng nghiệp B (`targetEmployeeId`) | `swapRequest.id` |
| `SHIFT_SWAP_PEER_RESPONDED` | `shift` | Đồng nghiệp B đồng ý hoặc từ chối | Đồng ý ➔ Quản lý chi nhánh + A; Từ chối ➔ A | `swapRequest.id` |
| `SHIFT_SWAP_RESOLVED` | `shift` | Quản lý duyệt hoặc từ chối đổi ca | Cả nhân viên A và nhân viên B | `swapRequest.id` |
| `ATTENDANCE_ADJUSTED` | `attendance` | Quản lý điều chỉnh/bổ sung bảng công ngày | Nhân sự có bảng công vừa được điều chỉnh | `summary.id` |
| `LEAVE_REQUEST_SUBMITTED` | `leave` | Nhân viên nộp đơn xin nghỉ phép mới | Quản lý chi nhánh (`manager`, `owner`) | `leaveRequest.id` |
| `LEAVE_REQUEST_REVIEWED` | `leave` | Quản lý duyệt / từ chối / thu hồi đơn nghỉ phép | Nhân sự sở hữu đơn nghỉ phép | `leaveRequest.id` |
| `PAYROLL_SUBMITTED` | `payroll` | Kế toán gửi trình duyệt bảng lương kỳ | Chủ sở hữu (`owner`) | `branchId` |
| `PAYROLL_PUBLISHED` | `payroll` | Chủ sở hữu phê duyệt (`reviewed`) bảng lương kỳ | Từng nhân sự có phiếu lương trong kỳ tại chi nhánh | `payrollRecord.id` |

*(Người thực hiện thao tác `actorUserId` luôn được tự động loại trừ khỏi danh sách nhận để không tự gửi thông báo cho chính mình).*

---

## 3. CHI TIẾT CÁC LUỒNG & KHẾ ƯỚC GIAO TIẾP

### LUỒNG N1 — GIAO THỨC SOCKET.IO THỜI GIAN THỰC (`/notifications`)

- **Namespace:** `/notifications` (CORS đồng bộ với cấu hình `app.corsOrigin`).
- **Cách kết nối từ ReactJS (Web Admin & Web Portal Nhân viên):**
  ```ts
  const socket = io(`${API_ORIGIN}/notifications`, {
    auth: { token: accessToken },
    transports: ['websocket'],
  });
  ```
- **3 Sự kiện Server đẩy xuống Client:**
  1. `notification:connected`: Gửi ngay khi kết nối thành công `{ userId, unreadCount }` để biểu tượng quả chuông hiển thị số lượng chưa đọc tức thì.
  2. `notification:new`: Gửi ngay khi có thông báo mới `{ notification: NotificationView, unreadCount: number }`.
  3. `notification:unread_count`: Gửi đồng bộ `{ unreadCount: number }` khi người dùng bấm "Đã đọc" ở một tab trình duyệt khác.

---

### LUỒNG N2 — DỊCH VỤ PHÁT THÔNG BÁO NỘI BỘ & BULLMQ WORKER

`NotificationService` export 3 hàm tiện ích sạch để các phân hệ nghiệp vụ gọi trong 1 dòng:
1. `notifyUsers(params: { tenantId, userIds, excludeUserId?, type, title, body, relatedEntityId? })`
2. `notifyEmployees(params: { tenantId, employeeIds, excludeUserId?, type, title, body, relatedEntityId? })` — tự tra cứu tài khoản `User` đang hoạt động (`deletedAt: null`) ứng với các `employeeIds`.
3. `notifyBranchRoles(params: { tenantId, branchId, roles: BranchRole[], excludeUserId?, type, title, body, relatedEntityId? })` — tự tra cứu các tài khoản giữ vai trò (`manager` của `branchId`, `accountant` của `branchId`, hoặc `owner` toàn công ty).

---

### LUỒNG N3 — TRA CỨU HỘP THƯ & SỐ LƯỢNG CHƯA ĐỌC (REST API)

1. **`GET /api/v1/notifications`**
   - **Query (`FilterNotificationDto`):** `unreadOnly?: boolean` (mặc định `false`), `type?: string`, `page` (mặc định `1`), `limit` (mặc định `20`, tối đa `100`).
   - Luôn lọc cứng `where: { tenantId, userId: actor.userId }`, sắp xếp `createdAt DESC`.
2. **`GET /api/v1/notifications/unread-count`**
   - Trả về `{ unreadCount: number }`.

---

### LUỒNG N4 — ĐÁNH DẤU ĐÃ ĐỌC (`read` & `read-all`)

1. **`PATCH /api/v1/notifications/read-all`** *(Đặt route tĩnh `read-all` đứng trước `:notificationId/read` trong Controller để không bị bắt nhầm UUID)*:
   - Cập nhật `readAt = nowUtc()` cho toàn bộ thông báo có `readAt = null` của `(tenantId, actor.userId)`.
   - Phát sự kiện WebSocket `notification:unread_count` (`{ unreadCount: 0 }`) sang mọi tab đang mở của người dùng đó.
   - Trả `{ updatedCount: number, unreadCount: 0 }`.
2. **`PATCH /api/v1/notifications/:notificationId/read`**:
   - Tìm thông báo theo `{ id: notificationId, tenantId, userId: actor.userId }` (không thấy hoặc thuộc người khác ➔ `404 ERR_NOT_FOUND`).
   - Nếu `readAt === null` thì cập nhật `readAt = nowUtc()` (nếu đã đọc sẵn thì giữ nguyên — idempotent).
   - Phát lại `notification:unread_count` mới nhất qua WebSocket và trả thông báo đã cập nhật.

---

## 4. ÁNH XẠ VÀO CẤU TRÚC THƯ MỤC (`backend/src/modules/notification/`)

Giữ nguyên cấu trúc 4 file sẵn có + 1 file DTO trong thư mục `notification/dto/` đã tạo sẵn:

| File | Trách nhiệm chi tiết |
| :--- | :--- |
| [`dto/filter-notification.dto.ts`](file:///D:/face-shift-system/backend/src/modules/notification/dto/filter-notification.dto.ts) | `FilterNotificationDto` (kế thừa `PaginationDto`: `unreadOnly?`, `type?`) |
| [`notification.gateway.ts`](file:///D:/face-shift-system/backend/src/modules/notification/notification.gateway.ts) | `@WebSocketGateway({ namespace: '/notifications' })`, xác thực JWT + phiên Redis khi kết nối, quản lý phòng `user:{tenantId}:{userId}`, phát sự kiện thời gian thực |
| [`notification.service.ts`](file:///D:/face-shift-system/backend/src/modules/notification/notification.service.ts) | `NotificationService` (N2–N5: hộp thư REST, giải mã người nhận theo `employeeIds`/`branchRoles`, đẩy hàng đợi) + `NotificationProcessor` (`@Processor('notification')`) |
| [`notification.controller.ts`](file:///D:/face-shift-system/backend/src/modules/notification/notification.controller.ts) | 4 REST endpoint tại `/api/v1/notifications` (`GET /`, `GET /unread-count`, `PATCH /read-all`, `PATCH /:id/read`) |
| [`notification.module.ts`](file:///D:/face-shift-system/backend/src/modules/notification/notification.module.ts) | Import `AuthModule`; đăng ký Controller + Gateway + Service + Processor; **export `NotificationService`** |

**Sơ đồ phụ thuộc một chiều (0% Circular Dependency):**
- `NotificationModule` chỉ import `AuthModule` (và thêm 1 hàm nội bộ trên `AuthService` để tra cứu danh sách `userId` hoạt động theo `employeeIds` / `branchRoles` mà không đọc chéo bảng `users`!).
- Các phân hệ `ShiftModule`, `AttendanceModule`, `LeaveModule`, `PayrollModule` import `NotificationModule` theo đúng 1 chiều từ trên xuống.

---

## 5. CÁC QUYẾT ĐỊNH THIẾT KẾ ĐÃ CHỐT (11/12/2026)

1. **N-D1 (Database):** Giữ nguyên bảng `notifications` và chỉ mục `@@index([userId, readAt])` hiện tại, không phát sinh migration mới.
2. **N-D2 (Nối dây tự động toàn nền tảng — Luồng N5):** Nối dây phát thông báo bất đồng bộ qua hàng đợi `BullMQ` trực tiếp từ cả 4 phân hệ nghiệp vụ (`shift`, `attendance`, `leave`, `payroll`) theo đúng bảng 9 sự kiện chuẩn ở Mục 2.
