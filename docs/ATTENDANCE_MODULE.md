# ĐẶC TẢ PHÂN HỆ 6: CHẤM CÔNG & TỔNG HỢP CÔNG NGÀY (ATTENDANCE ENGINE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/attendance/` ⟷ WEB KIOSK ⟷ WEB ADMIN ⟷ WEB PORTAL NHÂN VIÊN (REACTJS)

> [!IMPORTANT]
> Phân hệ này là **trái tim ghi nhận thời gian thực và hạch toán giờ công** của toàn hệ thống, kết nối trực tiếp đầu ra của **Phân hệ 4 (`biometric/` — Nhận diện khuôn mặt & Kiosk)** và **Phân hệ 5 (`shift/` — Khung ca, Ca gãy, Ca qua đêm & Hỗ trợ liên chi nhánh)** để tạo nguồn dữ liệu chuẩn xác, bất biến cho **Phân hệ 7 (`leave/`)** và **Phân hệ 8 (`payroll/`)**. Tài liệu đối chiếu nghiêm ngặt 100% với `API_CONTRACT.md` (Mục 3, 5.2, 5.3, 6), `BUSINESS_RULES.md` (Mục 2.2, 3.3, 4, 5.2), `TECH_RULES.md` (Mục 1.1, 2, 3, 4) và `backend/prisma/schema.prisma` (dòng 584–686).

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã luồng | Tên luồng nghiệp vụ | Endpoint / Tiến trình chính | Thành phần phụ trách | Quyền / Cơ chế xác thực |
| :--- | :--- | :--- | :--- | :--- |
| **A1** | Chấm công Trực tuyến bằng Khuôn mặt & Cấp URL Ảnh Minh chứng R2 | `POST /api/v1/attendance/verify-face`<br/>`POST /api/v1/attendance/evidence-upload-url` | `AttendanceController` ➔ `AttendanceService` | `@Public()` + Khóa thiết bị `X-Kiosk-Key` |
| **A2** | Cấp mã dự phòng & Chấm công bằng Mã PIN / QR Dự phòng | `POST /api/v1/attendance/fallback-codes`<br/>`POST /api/v1/attendance/fallback-code` | `AttendanceController` ➔ `AttendanceService` | Cấp mã: `staff` / `owner` / `manager`<br/>Chấm tại Kiosk: `X-Kiosk-Key` |
| **A3** | Đồng bộ Lô Chấm công Ngoại tuyến (`Offline-First Batch Sync`) | `POST /api/v1/attendance/sync-offline-batch` | `AttendanceController` ➔ `AttendanceService` | `@Public()` + Khóa thiết bị `X-Kiosk-Key` |
| **A4** | Động cơ Tính Tổng hợp Công Ngày & BullMQ Worker | Hàng đợi `attendance-summary` (`recalculate-daily-summary`) | `AttendanceSummaryService` (`@Processor`) | Nội bộ Backend (Bất đồng bộ & Đồng bộ) |
| **A5** | Tra cứu Bảng Tổng hợp Công Ngày & Nhật ký Sự kiện Gốc | `GET /api/v1/attendance/daily-summaries`<br/>`GET /api/v1/attendance/daily-summaries/:id`<br/>`GET /api/v1/attendance/events` | `AttendanceSummaryController`<br/>`AttendanceController` | `owner`, `manager`, `accountant` (theo chi nhánh); `staff` (chỉ xem cá nhân) |
| **A6** | Quản lý Điều chỉnh / Sửa công (Bất biến sự kiện gốc) | `POST /api/v1/attendance/adjustments` | `AttendanceSummaryController` ➔ `AttendanceSummaryService` | `owner`, `manager` (đúng chi nhánh, kỳ chưa khóa) |
| **A7** | Khóa sổ & Mở khóa Kỳ công theo Chi nhánh (`Period Lock`) | `GET`, `POST`, `DELETE /api/v1/attendance/period-locks...` | `AttendanceSummaryController` ➔ `AttendanceSummaryService` | Xem: Quản trị/Kế toán; Khóa: `owner`, `manager`, `accountant`; Mở khóa: chỉ `owner` |
| **A8** | API nội bộ cho Phân hệ Nghỉ phép (`leave`) & Tính lương (`payroll`) | *(Các hàm export từ `AttendanceModule`)* | `AttendanceService` & `AttendanceSummaryService` | Nội bộ Backend |

---

## 1. KIẾN TRÚC DỮ LIỆU & NGUYÊN TẮC BẤT BIẾN CỐT LÕI

### 1.1. Sơ đồ 5 Thực thể Phân hệ Chấm công (`schema.prisma` dòng 584–686)

```mermaid
erDiagram
    KIOSK ||--o{ FACE_VERIFICATION_LOG : "đối sánh pgvector"
    FACE_VERIFICATION_LOG |o--o| ATTENDANCE_EVENT : "verification_log_id (UK)"
    SHIFT |o--o{ ATTENDANCE_EVENT : "ghép vào ca thực tế"
    EMPLOYEE ||--o{ ATTENDANCE_EVENT : "ghi sự kiện Append-Only"
    EMPLOYEE ||--o{ ATTENDANCE_FALLBACK_CODE : "mã PIN / QR dự phòng 1 lần"
    EMPLOYEE ||--o{ DAILY_ATTENDANCE_SUMMARY : "tổng hợp công ngày"
    SHIFT |o--o{ DAILY_ATTENDANCE_SUMMARY : "1 dòng / ca (hỗ trợ ca gãy)"
    DAILY_ATTENDANCE_SUMMARY ||--o{ ATTENDANCE_ADJUSTMENT : "lịch sử sửa công"
    BRANCH ||--o{ ATTENDANCE_PERIOD_LOCK : "khóa sổ kỳ YYYY-MM"

    ATTENDANCE_EVENT {
        uuid id PK
        uuid tenant_id
        uuid branch_id "Chi nhánh đặt Kiosk thực tế"
        uuid employee_id FK
        uuid shift_id FK "nullable (ca đột xuất ngoài lịch)"
        uuid verification_log_id FK "nullable, unique"
        enum event_type "check_in | check_out | break_start | break_end | manager_adjust"
        enum method "face_id | qr_fallback | pin_fallback | manual"
        jsonb location "Tọa độ GPS lúc chấm"
        string evidence_image_url "nullable"
        jsonb payload "Metadata kiểm toán / offline sequence"
        string idempotency_key UK "Chống trùng lặp tuyệt đối"
        timestamptz occurred_at "Mốc sự kiện diễn ra (UTC)"
        timestamptz recorded_at "Mốc Server lưu vào DB (UTC)"
    }
    ATTENDANCE_FALLBACK_CODE {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid employee_id
        string code "Mã 6 số hoặc token QR ngắn hạn"
        timestamptz expires_at "Hết hạn sau 5 phút"
        timestamptz used_at "NULL = chưa sử dụng"
    }
    DAILY_ATTENDANCE_SUMMARY {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid employee_id FK
        uuid shift_id FK "Unique (employee_id, date, shift_id)"
        date date "Ngày hạch toán công (Business Date)"
        timestamptz first_check_in "Giờ vào đầu tiên"
        timestamptz last_check_out "Giờ ra cuối cùng"
        decimal actual_work_hours "Decimal(5,2)"
        int late_minutes "Phút đi trễ"
        int early_leave_minutes "Phút về sớm"
        decimal overtime_hours "Decimal(5,2)"
        enum status "present | absent | late | leave | holiday | off"
        timestamptz rebuilt_at
    }
    ATTENDANCE_ADJUSTMENT {
        uuid id PK
        uuid tenant_id
        uuid summary_id FK
        uuid adjusted_by "User ID của Quản lý / Owner"
        string reason "Lý do sửa công bắt buộc"
        jsonb before_snapshot "Ảnh chụp trước khi sửa"
        jsonb after_snapshot "Ảnh chụp sau khi sửa"
        timestamptz created_at
    }
    ATTENDANCE_PERIOD_LOCK {
        uuid id PK
        uuid tenant_id
        uuid branch_id FK "Unique (branch_id, period)"
        string period "Định dạng YYYY-MM"
        timestamptz locked_at
        uuid locked_by
        string note
    }
```

### 1.2. Năm Nguyên tắc Kiến trúc Bắt buộc (`TECH_RULES.md` & `BUSINESS_RULES.md`)

1. **Bất biến Sự kiện Gốc — Append-Only (`TECH_RULES.md` Mục 4.1):**
   - Bảng `attendance_events` **chỉ được phép `INSERT`**, tuyệt đối **CẤM `UPDATE` hoặc `DELETE`** bất kỳ dòng sự kiện gốc nào.
   - Mọi điều chỉnh giờ công của Quản lý bắt buộc đi qua bảng `attendance_adjustments` (lưu `beforeSnapshot` + `afterSnapshot`) và ghi nối tiếp một sự kiện mới có `eventType = 'manager_adjust'`.
2. **Đồng hồ Máy chủ Là Chân lý Duy nhất — Zero-Trust Clock (`BUSINESS_RULES.md` Mục 4.1 & `TECH_RULES.md` Mục 3.2):**
   - Với mọi lượt chấm công trực tuyến (Luồng **A1**, **A2**), cột `occurredAt` **bắt buộc lấy `nowUtc()` trực tiếp từ Server**, bỏ qua hoàn toàn đồng hồ của trình duyệt/thiết bị để triệt tiêu hành vi chỉnh lùi giờ máy tính nhằm né phạt đi trễ.
   - Riêng luồng đồng bộ ngoại tuyến từ Kiosk (Luồng **A3**), Server ghi nhận `occurredAt` lúc Kiosk mất mạng (sau khi kiểm tra biên chống tua ngược/tua tới bất hợp lý và kỳ công chưa khóa) đồng thời đóng dấu `recordedAt = nowUtc()` để phân biệt minh bạch thời điểm quẹt và thời điểm đồng bộ.
3. **Thiết kế Mở rộng bằng Strategy Pattern (`TECH_RULES.md` Mục 1.1 — S.O.L.I.D / OCP):**
   - Tách biệt hoàn toàn khâu **Xác thực phương thức chấm công** qua giao diện `IVerificationStrategy` với 3 lớp triển khai độc lập:
     - `FaceVerificationStrategy` (`AttendanceMethod.face_id`)
     - `PinFallbackVerificationStrategy` (`AttendanceMethod.pin_fallback`)
     - `QrFallbackVerificationStrategy` (`AttendanceMethod.qr_fallback`)
   - Controller không chứa chuỗi `switch-case`; khi cần bổ sung phương thức mới trong tương lai chỉ cần đăng ký thêm Strategy mà không sửa đổi đường ống ghi nhận sự kiện lõi.
4. **Phân tách Ghi nhận Sự kiện & Tính toán Tổng hợp Công (`TECH_RULES.md` Mục 1.1 — SRP):**
   - `AttendanceService`: Chỉ đảm nhiệm kiểm tra hợp lệ, xác thực Kiosk/Strategy, ghi `AttendanceEvent` tốc độ cao (phản hồi dưới vài chục mili-giây cho màn hình Kiosk) và đẩy thông điệp vào hàng đợi BullMQ `QUEUE_NAMES.ATTENDANCE_SUMMARY`.
   - `AttendanceSummaryService`: Worker chạy ngầm nhận job từ hàng đợi để tổng hợp lại `DailyAttendanceSummary`, cộng với xử lý Điều chỉnh công và Khóa sổ kỳ công.
5. **Hỗ trợ Trọn vẹn Ca Chuẩn, Ca Gãy (2 ca/ngày) và Ca Qua Đêm (`TECH_RULES.md` Mục 1.1 — LSP & `BUSINESS_RULES.md` Mục 2.2):**
   - Ràng buộc `@@unique([employeeId, date, shiftId])` trên `DailyAttendanceSummary` cho phép 1 nhân viên làm **2 ca gãy trong cùng 1 ngày** (ví dụ Ca Sáng `06:00–10:00` và Ca Tối `18:00–22:00`, cách nhau đủ 8 tiếng nghỉ) được hạch toán thành **2 dòng công độc lập, chính xác theo từng `shiftId`**.
   - Với **Ca qua đêm (`isOvernight = true`, ví dụ `22:00` hôm nay đến `06:00` sáng mai)**: ngày công `date` (`Business Date`) luôn quy chiếu về **ngày bắt đầu ca theo múi giờ chi nhánh (`branch.timezone`)**, không bao giờ bị chẻ làm 2 ngày.

> [!WARNING]
> **Xử lý Bẫy `NULL` trong `UNIQUE (employee_id, date, shift_id)` của PostgreSQL:**
> Trong PostgreSQL tiêu chuẩn, hai giá trị `NULL` không bị coi là trùng nhau trong ràng buộc `UNIQUE`. Do đó khi nhân sự đi làm đột xuất chưa xếp lịch (`shiftId = null`), lệnh `upsert` thông thường sẽ không chặn được 2 tiến trình song song tạo ra 2 dòng công trùng lặp `(employeeId, date, null)`.
> **Giải pháp bắt buộc trong `AttendanceSummaryService`:** Mọi thao tác tạo/cập nhật `DailyAttendanceSummary` đều phải bọc trong **`PrismaService.withAdvisoryLock("att-summary:" + employeeId + ":" + dateYmd)`**, sau đó dùng `findFirst` + `update`/`create` bên trong Transaction để đảm bảo **không bao giờ sinh dòng trùng lặp** dù `shiftId` có giá trị hay bằng `null`!

---

## 2. KIẾN TRÚC STRATEGY PATTERN & ĐƯỜNG ỐNG GHI NHẬN SỰ KIỆN LÕI

```mermaid
flowchart TD
    Req["Kiosk gửi Request (verify-face / fallback-code) + X-Kiosk-Key"] --> Idem{"Kiểm tra idempotencyKey<br/>trong attendance_events"}
    Idem -- "Đã tồn tại" --> Err409["409 ERR_IDEMPOTENCY_DUPLICATE"]
    Idem -- "Hợp lệ" --> Strat["Định tuyến qua IVerificationStrategy<br/>(face_id | pin_fallback | qr_fallback)"]
    Strat --> Verify["1. Xác thực Kiosk (X-Kiosk-Key, active)<br/>2. Xác thực Khuôn mặt pgvector HOẶC Mã PIN/QR 1 lần"]
    Verify -- "Thất bại" --> ErrAuth["401 / 404 / 400 / 429"]
    Verify -- "Thành công (employeeId, branchId)" --> EmpCheck["Kiểm tra Nhân sự active / probation"]
    EmpCheck --> Geo["Kiểm tra Geofencing GPS (Haversine <= 150m nếu có tọa độ)"]
    Geo --> Cooldown{"Kiểm tra Cooldown 60s trên Redis<br/>attendance:cooldown:tenant:emp"}
    Cooldown -- "Đang trong 60s" --> Err429["429 ERR_TOO_MANY_REQUESTS (Chống quẹt đúp)"]
    Cooldown -- "Hợp lệ" --> ShiftMatch["Ghép ca qua ShiftService.findMatchingShiftForAttendance<br/>(Xét cả ca gốc & ca mượn liên chi nhánh)"]
    ShiftMatch --> LockCheck{"Kiểm tra Kỳ công YYYY-MM<br/>đã khóa sổ chưa?"}
    LockCheck -- "Đã khóa" --> Err403["403 ERR_PERIOD_LOCKED"]
    LockCheck -- "Chưa khóa" --> InferType["Suy luận eventType tự động<br/>(check_in / check_out / break_start / break_end)"]
    InferType --> Save["INSERT bất biến vào attendance_events (occurredAt = nowUtc)"]
    Save --> RedisSet["Đặt khóa Cooldown 60s trên Redis"]
    RedisSet --> Enqueue["Đẩy Job vào BullMQ queue: attendance-summary"]
    Enqueue --> Done["201 Created: Trả kết quả hiển thị ngay lên màn hình Kiosk"]
```

---

## 3. CHI TIẾT TỪNG LUỒNG NGHIỆP VỤ

### LUỒNG A1 — CHẤM CÔNG TRỰC TUYẾN BẰNG KHUÔN MẶT (`POST /api/v1/attendance/verify-face`)

**Endpoint:** `POST /api/v1/attendance/verify-face` *(Khớp 100% `API_CONTRACT.md` Mục 5.2 & Mục 6)*
- **Cơ chế xác thực:** `@Public()` kết hợp Header bắt buộc `X-Kiosk-Key: ksk_<64_hex>` (Nguyên tắc Đặc quyền tối thiểu — Kiosk không cầm JWT của Quản lý).

**Request Payload (`VerifyFaceAttendanceDto` trong `dto/checkin-event.dto.ts`):**
```json
{
  "kioskId": "kiosk-uuid-123",
  "idempotencyKey": "unique-kiosk-event-uuid-999",
  "descriptor": [0.0123, -0.0456, 0.0891, "... mảng đúng 512 số float ..."],
  "modelVersion": "mobilefacenet_v1",
  "livenessPassed": true,
  "location": { "latitude": 21.0285, "longitude": 105.8542 },
  "evidenceImageUrl": "https://cdn.faceshift.vn/evidence/opt-thumb.jpg",
  "eventType": "check_in"
}
```
*(Trường `eventType` là tùy chọn: nếu không truyền, Backend tự động suy luận chính xác `check_in` hay `check_out`; nếu nhân viên bấm nút "Nghỉ giữa ca / Vào lại ca" trên Kiosk thì truyền `break_start` / `break_end`).*

**Trình tự xử lý chi tiết:**
1. **Chống gửi trùng (`Idempotency`):** Kiểm tra `idempotencyKey` trên `attendance_events`. Nếu đã tồn tại ➔ ném `409 ERR_IDEMPOTENCY_DUPLICATE`.
2. **Thực thi `FaceVerificationStrategy`:**
   - Gọi `BiometricService.verifyFaceFromKiosk(dto, rawKioskKey)` (Phân hệ 4).
   - Hàm này đã xác thực `kioskId` + `X-Kiosk-Key`, kiểm tra `livenessPassed`, quét `pgvector` HNSW với ngưỡng `faceMatchThreshold` + khoảng cách an toàn sinh đôi `Top-2 Margin >= 0.03`, tự động commit log vào `face_verification_logs` và trả về `{ verificationLogId, tenantId, branchId, kioskId, employeeId, employeeHomeBranchId, employeeCode, fullName, confidenceScore, occurredAt }`.
3. **Kiểm tra trạng thái Nhân sự:** Xác nhận nhân sự đang `active` hoặc `probation` (`ERR_EMPLOYEE_NOT_ACTIVE` nếu bị đình chỉ/nghỉ việc).
4. **Kiểm tra Rào địa lý (`Geofencing`):**
   - Lấy thông tin chi nhánh đặt Kiosk qua `TenantService.getActiveBranchOrThrow(tenantId, branchId)`.
   - Nếu `branch.coordinates` có cấu hình `{ latitude, longitude }` và request có gửi `location`: tính khoảng cách mặt cầu **Haversine**. Nếu vượt quá **`150 mét`** ➔ chặn `400 ERR_VALIDATION` (*"Tọa độ thiết bị nằm ngoài phạm vi địa lý cho phép của chi nhánh."*).
5. **Chống Quẹt Đúp (`Cooldown 60 giây`):**
   - Kiểm tra khóa Redis `attendance:cooldown:{tenantId}:{employeeId}`. Nếu đang tồn tại ➔ chặn `429 ERR_TOO_MANY_REQUESTS` (*"Bạn vừa chấm công thành công cách đây ít giây, vui lòng không đứng quét lặp lại."*).
6. **Ghép Ca & Kiểm tra Quyền Chấm công Liên chi nhánh:**
   - Gọi `ShiftService.findMatchingShiftForAttendance({ tenantId, branchId, employeeId, timestampUtc: occurredAt })`.
   - **Trường hợp nhân sự thuộc chi nhánh khác (`employeeHomeBranchId !== branchId`):**
     - Nếu tìm thấy ca `Shift` tại `branchId` (nhân sự được cử đi hỗ trợ liên chi nhánh qua Luồng S8 của Phân hệ 5) ➔ **Cho phép hợp lệ**.
     - Nếu **không có ca** tại `branchId` ➔ **Chặn ngay `403 ERR_FORBIDDEN_ROLE`** (*"Nhân sự thuộc chi nhánh khác và không có lịch phân công hỗ trợ tại chi nhánh này."*).
   - **Kiểm tra cửa sổ Check-in sớm (`BUSINESS_RULES.md` Mục 4.3):**
     - Khi sự kiện chuẩn bị ghi là `check_in` cho một ca đã tìm thấy: chỉ cho phép check-in sớm tối đa **60 phút** trước `shift.startTime` (`occurredAt >= shift.startTime - 60 phút`). Nếu nhân viên đến quá sớm (ví dụ ca 14:00 chiều nhưng 12:15 trưa đã quẹt) ➔ từ chối nhắc nhở `400 ERR_VALIDATION` (*"Chưa tới khung giờ mở chấm công cho ca làm việc (cho phép sớm tối đa 60 phút)."*).
7. **Kiểm tra Kỳ công Khóa sổ (`Period Lock`):**
   - Xác định `businessDate` (nếu có `shift` thì lấy ngày bắt đầu `shift.startTime` theo `branch.timezone`; nếu `shift = null` thì lấy ngày của `occurredAt` theo `branch.timezone`) ➔ rút ra `period = "YYYY-MM"`.
   - Nếu `(branchId, period)` đã có trong `attendance_period_locks` ➔ chặn `403 ERR_PERIOD_LOCKED`.
8. **Tự động Suy luận Loại sự kiện (`eventType`) & Xử lý `autoClockoutHours`:**
   - Truy vấn sự kiện gần nhất của nhân sự trong cùng `shiftId` (hoặc trong vòng `autoClockoutHours` gần nhất nếu `shiftId = null`):
     - Chưa có sự kiện mở (hoặc sự kiện `check_in` cũ không gắn ca đã trôi qua quá `tenantSettings.autoClockoutHours`) ➔ **`check_in`**.
     - Sự kiện gần nhất là `check_in` hoặc `break_end`: mặc định chuyển sang **`check_out`** (hoặc `break_start` nếu nhân sự chủ động chọn nghỉ giữa ca).
     - Sự kiện gần nhất là `break_start`: chuyển sang **`break_end`** (hoặc `check_out` nếu chọn tan ca luôn).
     - Sự kiện gần nhất đã là `check_out` (cùng ca còn trong khung giờ): ghi nhận thêm lượt **`check_out`** cập nhật mốc ra về muộn nhất.
9. **Ghi `AttendanceEvent` & Đẩy Hàng đợi Tính công:**
   - `INSERT` vào `attendance_events` với `method = 'face_id'`, `verificationLogId`, `occurredAt`, `recordedAt = occurredAt`.
   - Đặt khóa Redis Cooldown 60 giây (`attendance:cooldown:{tenantId}:{employeeId}`).
   - Đẩy job `JOB_NAMES.RECALCULATE_DAILY_SUMMARY` (`{ tenantId, branchId, employeeId, dateYmd: businessDate, shiftId }`) vào `QUEUE_NAMES.ATTENDANCE_SUMMARY`.
   - Trả `201 Created` gồm tên nhân viên, mã nhân viên, loại sự kiện (`check_in`/`check_out`), giờ ghi nhận theo múi giờ chi nhánh, thông tin ca đã ghép để màn hình Kiosk phát âm thanh/hiển thị lời chào tức thì.

---

### LUỒNG A2 — CẤP MÃ & CHẤM CÔNG BẰNG MÃ PIN / QR DỰ PHÒNG (`fallback-code`)

Giải quyết tình huống thực tế (`BUSINESS_RULES.md` Mục 1.2 & 3.3): Nhân viên bị chấn thương vùng mặt, camera Kiosk bị ngược sáng gắt hoặc đã thử quét mặt thất bại quá `maxFaceRetries` (mặc định 3 lần).

#### Bước A2.1 — Cấp mã dự phòng dùng 1 lần (`POST /api/v1/attendance/fallback-codes`)
- **Quyền truy cập:** Đã đăng nhập JWT:
  - Nhân viên (`staff`) mở Cổng thông tin Web Nhân viên tự lấy mã cho chính mình (`actor.employeeId`), **hoặc**
  - Quản lý ca (`owner`, `manager` đúng chi nhánh) bấm cấp mã hộ cho nhân viên quên mang điện thoại.
- **Xử lý:**
  1. Kiểm tra nhân sự đang `active` hoặc `probation`.
  2. Vô hiệu hóa các mã dự phòng cũ chưa sử dụng của nhân sự đó (`expiresAt = nowUtc()`).
  3. Sinh mã ngẫu nhiên an toàn mật mã `code` gồm **6 chữ số** (`crypto.randomInt(100000, 1000000)`), lưu vào `attendance_fallback_codes` với thời hạn ngắn **`5 phút`** (`expiresAt = nowUtc() + 5 phút`, `usedAt = null`).
  4. Trả về `{ code, employeeCode, expiresAt, qrPayload }` (Frontend Cổng Nhân viên vừa hiển thị 6 chữ số để bấm phím PIN, vừa vẽ mã QR chứa `{ employeeCode, code, method: "qr_fallback" }` để đưa lên trước camera Kiosk quét nhanh!).
- **Vì sao cơ chế này chống được chấm công hộ từ xa?**
  - Dù nhân viên mở lấy mã ở nhà, mã đó **chỉ có hiệu lực khi được nhập/quét trực tiếp trên thiết bị Kiosk vật lý tại cửa hàng** (yêu cầu `X-Kiosk-Key` hợp lệ + đúng chi nhánh có ca làm + dùng duy nhất 1 lần trong 5 phút).

#### Bước A2.2 — Chấm công bằng Mã PIN / QR trên Kiosk (`POST /api/v1/attendance/fallback-code`)
- **Endpoint:** `POST /api/v1/attendance/fallback-code` *(Khớp 100% `API_CONTRACT.md` Mục 6)*
- **Cơ chế xác thực:** `@Public()` + Header `X-Kiosk-Key`.
- **Request Payload (`FallbackCheckinDto` trong `dto/checkin-event.dto.ts`):**
  ```json
  {
    "kioskId": "kiosk-uuid-123",
    "idempotencyKey": "unique-fallback-uuid-001",
    "employeeCode": "NV002",
    "code": "839201",
    "method": "pin_fallback",
    "location": { "latitude": 21.0285, "longitude": 105.8542 }
  }
  ```
  *(Hỗ trợ truyền `employeeCode` thân thiện để nhân viên gõ trên bàn phím Kiosk thay vì phải nhớ UUID `employeeId`; đồng thời vẫn chấp nhận `employeeId` nếu quét từ mã QR).*

- **Cơ chế Chống Dò Mã Brute-Force (`BUSINESS_RULES.md` Mục 3.3 & `system.constant.ts`):**
  1. Kiểm tra khóa phong tỏa trên Redis `attendance:pin-lock:{kioskId}`: nếu đang tồn tại ➔ từ chối ngay **`429 ERR_TOO_MANY_REQUESTS`** (*"Thiết bị Kiosk đã nhập sai mã dự phòng quá 5 lần trong 1 phút. Vui lòng đợi 5 phút để mở khóa."*).
  2. Thực thi `PinFallbackVerificationStrategy` hoặc `QrFallbackVerificationStrategy`:
     - Tìm nhân sự theo `(tenantId, employeeCode | employeeId)` và tìm bản ghi `attendance_fallback_codes` khớp `(tenantId, employeeId, code, usedAt: null, expiresAt > nowUtc())`.
     - **Nếu sai mã hoặc hết hạn:**
       - Tăng bộ đếm cửa sổ trượt 60 giây `attendance:pin-fail:{kioskId}` (`PIN_ATTEMPT_WINDOW_SECONDS = 60`).
       - Nếu số lần sai `> MAX_PIN_ATTEMPTS` (`5` lần sai trong 1 phút — khớp chính xác `BUSINESS_RULES.md` Mục 3.3): đặt khóa `attendance:pin-lock:{kioskId}` với `TTL = PIN_LOCKOUT_SECONDS` (`300` giây = 5 phút) và ném lỗi **`429 ERR_TOO_MANY_REQUESTS`**!
       - Nếu chưa chạm trần khóa: ném `401 ERR_UNAUTHORIZED` (*"Mã dự phòng không chính xác hoặc đã hết hạn."*).
     - **Nếu đúng mã:**
       - Đánh dấu sử dụng nguyên tử `updateMany({ where: { id: fallback.id, usedAt: null }, data: { usedAt: nowUtc() } })` (nếu `count === 0` chứng tỏ mã vừa bị quẹt trùng mili-giây ➔ từ chối `401`).
       - Xóa bộ đếm sai `attendance:pin-fail:{kioskId}`.
  3. Chuyển tiếp vào cùng đường ống kiểm tra Geofencing ➔ Cooldown 60s ➔ Ghép ca ➔ Ghi `AttendanceEvent` (`method = 'pin_fallback' | 'qr_fallback'`) ➔ Đẩy job tính công giống hệt Luồng A1!

---

### LUỒNG A3 — ĐỒNG BỘ LÔ CHẤM CÔNG NGOẠI TUYẾN (`POST /api/v1/attendance/sync-offline-batch`)

**Endpoint:** `POST /api/v1/attendance/sync-offline-batch` *(Khớp 100% `API_CONTRACT.md` Mục 5.3 & Mục 6)*
- **Cơ chế xác thực:** `@Public()` + Header `X-Kiosk-Key`.
- **Bối cảnh (`BUSINESS_RULES.md` Mục 4.2):** Khi cửa hàng mất Internet tạm thời, trình duyệt Web Kiosk vẫn nhận diện khuôn mặt cục bộ (nhờ cache danh sách vector mẫu được mã hóa trên IndexedDB/OPFS của Kiosk) và xếp hàng các sự kiện vào bộ nhớ cục bộ kèm `deviceSequence` tăng dần. Khi mạng khôi phục, Kiosk đẩy gói đồng bộ lên Server.

**Request Payload (`SyncOfflineBatchDto` — `dto/sync-offline-batch.dto.ts`):**
```json
{
  "kioskId": "kiosk-uuid-123",
  "events": [
    {
      "employeeId": "emp-uuid-1",
      "method": "face_id",
      "idempotencyKey": "offline-uuid-1",
      "deviceSequence": 101,
      "occurredAt": "2026-10-17T07:55:00.000Z",
      "eventType": "check_in",
      "location": { "latitude": 21.0285, "longitude": 105.8542 }
    }
  ]
}
```
*(Giới hạn tối đa `100` sự kiện mỗi lô để bảo vệ bộ nhớ và thời gian phản hồi).*

**Quy trình xử lý an toàn & cô lập lỗi từng phần tử:**
1. Xác thực `kioskId` + `X-Kiosk-Key` qua `BiometricService.authenticateKiosk(...)`.
2. **Sắp xếp chuẩn hóa thứ tự:** Sắp xếp mảng `events` tăng dần theo `deviceSequence` (và `occurredAt` nếu bằng nhau) trước khi duyệt, đảm bảo lượt Vào ca luôn được xử lý trước lượt Ra ca của cùng nhân sự.
3. **Duyệt tuần tự từng sự kiện (Fault-Isolated Loop — 1 phần tử lỗi không làm sập cả lô):**
   - **Kiểm tra trùng `idempotencyKey`:** Nếu sự kiện đã có trong `attendance_events` (do lần đồng bộ trước mạng chập chờn bị timeout phản hồi) ➔ ghi kết quả phần tử là `status: "duplicate_ignored"` (Idempotent an toàn!).
   - **Kiểm tra biên thời gian chống gian lận đồng hồ:**
     - Nếu `occurredAt > nowUtc() + 5 phút` (đồng hồ thiết bị chạy nhanh bất thường) hoặc `occurredAt < nowUtc() - 7 ngày` (dữ liệu quá hạn lưu trữ ngoại tuyến) ➔ từ chối phần tử này (`status: "rejected"`, mã `ERR_VALIDATION`).
   - **Kiểm tra nhân sự & ghép ca tại mốc `occurredAt`:** Tìm ca hợp lệ tại `kiosk.branchId` vào đúng thời điểm `occurredAt`; kiểm tra kỳ công `"YYYY-MM"` của sự kiện — nếu kỳ công đã khóa sổ (`AttendancePeriodLock`) ➔ đánh dấu phần tử `status: "rejected"`, `errorCode: "ERR_PERIOD_LOCKED"`.
   - **Ghi nhận sự kiện hợp lệ:** `INSERT` vào `attendance_events` với `occurredAt = new Date(item.occurredAt)`, **`recordedAt = nowUtc()`**, `payload = { offlineSynced: true, deviceSequence: item.deviceSequence, kioskId }`.
4. **Gom nhóm & Đẩy Job Tính công Tối ưu:**
   - Tập hợp danh sách duy nhất (`Set`) các khóa `(employeeId, businessDate, shiftId)` có phát sinh sự kiện mới thành công trong lô và đẩy đúng bấy nhiêu job lên `QUEUE_NAMES.ATTENDANCE_SUMMARY` (ví dụ 20 sự kiện của 10 người chỉ đẩy tối đa 10 job thay vì 20 job trùng lặp).
5. Trả `200 OK` kèm báo cáo chi tiết `{ total, acceptedCount, duplicateCount, rejectedCount, results: [...] }` để Kiosk xóa các bản ghi đã đồng bộ khỏi bộ nhớ đệm cục bộ.

---

### LUỒNG A4 — ĐỘNG CƠ TÍNH TỔNG HỢP CÔNG NGÀY (`AttendanceSummaryService` & BullMQ Worker)

Tiến trình `@Processor(QUEUE_NAMES.ATTENDANCE_SUMMARY)` lắng nghe job `recalculate-daily-summary` (kèm cơ chế gọi trực tiếp dự phòng nếu cần làm tươi tức thời):

#### 4.1. Quy tắc Xác định Ngày Công (`Business Date`) & Tập Sự Kiện
- **Trường hợp có gắn Ca (`shiftId !== null`):**
  - Đọc thông tin `Shift` + `ShiftTemplate` + `Branch`.
  - **`Business Date` (`date`):** Luôn bằng `toBranchTime(shift.startTime, branch.timezone).format('YYYY-MM-DD')`.
    - *Ví dụ Ca qua đêm (`BUSINESS_RULES.md` Mục 2.2):* Ca từ `22:00` tối `2026-12-10` đến `06:00` sáng `2026-12-11` ➔ mọi lượt quẹt lúc `21:50` tối `10/12` và `06:05` sáng `11/12` đều gắn cùng `shiftId` và gom về duy nhất 1 dòng tổng hợp có **`date = 2026-12-10`**.
- **Trường hợp Chấm công Đột xuất Không gắn Ca (`shiftId === null`):**
  - Lấy toàn bộ sự kiện có `shiftId IS NULL` của `employeeId` nằm trong khoảng `00:00:00` đến `23:59:59.999` của `date` theo `branch.timezone`.

#### 4.2. Công thức Tính Toán Giờ Công Chuẩn Xác (`BUSINESS_RULES.md` Mục 4.3 & 4.4)

Đặt trong khóa giao dịch `withAdvisoryLock("att-summary:" + employeeId + ":" + dateYmd)`:

1. **Xác định Giờ vào đầu & Giờ ra cuối:**
   - `firstCheckIn` = $\min(\text{occurredAt})$ của các sự kiện `eventType = 'check_in'`.
   - `lastCheckOut` = $\max(\text{occurredAt})$ của các sự kiện `eventType = 'check_out'` thỏa mãn `occurredAt > firstCheckIn`.
2. **Tính Phút Đi trễ (`lateMinutes`) & Về sớm (`earlyLeaveMinutes`) (khi có `Shift`):**
   - Dùng bộ hàm chuẩn trong `src/common/utils/date-time.util.ts`:
     - Với `allowLate = shift.shiftTemplate?.allowLateMinutes ?? 0`:
       $$\text{diffLate} = \left\lfloor \frac{\text{firstCheckIn} - \text{shift.startTime}}{60000} \right\rfloor, \quad \text{lateMinutes} = \begin{cases} \text{diffLate} & \text{nếu } \text{diffLate} > \text{allowLate} \\ 0 & \text{ngược lại} \end{cases}$$
     - Với `allowEarly = shift.shiftTemplate?.allowEarlyLeaveMinutes ?? 0` (chỉ tính khi đã có `lastCheckOut`):
       $$\text{diffEarly} = \left\lfloor \frac{\text{shift.endTime} - \text{lastCheckOut}}{60000} \right\rfloor, \quad \text{earlyLeaveMinutes} = \begin{cases} \text{diffEarly} & \text{nếu } \text{diffEarly} > \text{allowEarly} \\ 0 & \text{ngược lại} \end{cases}$$
3. **Tính Thời gian Nghỉ giữa ca (`effectiveBreakMinutes`):**
   - Nếu nhân viên có quẹt cặp `break_start` / `break_end` thực tế: tính tổng số phút nghỉ thực tế `actualBreakMinutes`.
   - Với ca có định mức `templateBreak = shift.shiftTemplate?.breakDurationMinutes ?? 0`:
     - Nếu nhân viên làm xuyên qua khung ca (tổng thời gian hiện diện `grossMinutes > templateBreak * 2`): `effectiveBreakMinutes = max(actualBreakMinutes, templateBreak)`.
     - Nếu nhân viên xin về khẩn cấp ngay đầu ca (ví dụ mới vào làm 1 tiếng đã về, chưa tới giờ nghỉ giữa ca): chỉ trừ `actualBreakMinutes` để không làm âm hoặc trừ oan giờ làm thực tế.
4. **Tính Giờ Làm Việc Thực Tế (`actualWorkHours`) & Tăng Ca (`overtimeHours`):**
   - **Nếu thiếu `firstCheckIn` hoặc thiếu `lastCheckOut` (nhân viên đang trong ca hoặc quên Check-out):**
     - `actualWorkHours = 0.00`, `overtimeHours = 0.00` *(không tự động cộng khống giờ công khi chưa có bằng chứng Check-out để chống hành vi quẹt vào đầu giờ rồi bỏ về; Quản lý sẽ rà soát và duyệt giờ thực tế qua Luồng A6 `adjustments`)*.
   - **Nếu đã có đủ `firstCheckIn` và `lastCheckOut`:**
     - Để ngăn việc nhân viên đến sớm 45 phút ngồi uống nước trước giờ ca được tính nhầm thành làm thêm giờ (OT), mốc bắt đầu tính công trong ca chuẩn lấy:
       $$\text{effectiveCheckIn} = \begin{cases} \max(\text{firstCheckIn},\ \text{shift.startTime}) & \text{nếu có } \text{shift} \\ \text{firstCheckIn} & \text{nếu } \text{shiftId} = \text{null} \end{cases}$$
     - Chặn trần thời lượng phiên tối đa theo `tenantSettings.autoClockoutHours` (mặc định `12` giờ) đối với ca không lịch để chống treo phiên bất thường.
     - Công thức giờ thực tế (`BUSINESS_RULES.md` Mục 4.4):
       $$\text{netMinutes} = \max\left(0,\ \left\lfloor \frac{\text{lastCheckOut} - \text{effectiveCheckIn}}{60000} \right\rfloor - \text{effectiveBreakMinutes}\right)$$
       $$\text{actualWorkHours} = \text{round}\left(\frac{\text{netMinutes}}{60},\ 2\right)$$
     - Công thức giờ tăng ca (`overtimeHours`):
       - Với ca chuẩn có thời lượng định mức $\text{scheduledNetMinutes} = \max(0,\ (\text{shift.endTime} - \text{shift.startTime})_{\text{phút}} - \text{templateBreak})$:
         $$\text{overtimeMinutes} = \max(0,\ \text{netMinutes} - \text{scheduledNetMinutes})$$
         *(Làm tròn 2 chữ số thập phân sang giờ: `overtimeHours = round(overtimeMinutes / 60, 2)`).*
5. **Xác định Trạng thái Ngày công (`status: AttendanceSummaryStatus`) & Cập nhật Ca:**
   - Thứ tự ưu tiên quyết định `status`:
     1. Nếu có `firstCheckIn`: `lateMinutes > 0` ➔ **`late`**, ngược lại ➔ **`present`**.
     2. Nếu không có `firstCheckIn`:
        - Đang có đơn nghỉ phép đã duyệt (`LeaveRequest.status = 'approved'`) ➔ **`leave`**.
        - Rơi vào ngày Nghỉ lễ có hưởng lương của Công ty/Chi nhánh (`Holiday`) ➔ **`holiday`**.
        - Rơi vào ngày nghỉ hàng tuần (`branch.weeklyOffDays`) và không có ca phân công ➔ **`off`**.
        - Có ca đã công bố (`published` / `confirmed`) mà vắng mặt ➔ **`absent`**.
   - Nếu dòng công gắn với `shiftId` đã có đủ `firstCheckIn` và `lastCheckOut`: tự động chuyển `Shift.status` sang **`completed`** (khớp vòng đời ca ở Phân hệ 5).

---

### LUỒNG A5 — TRA CỨU BẢNG CÔNG NGÀY & LỊCH SỬ SỰ KIỆN (`GET /api/v1/attendance/daily-summaries`)

1. **`GET /api/v1/attendance/daily-summaries`** *(Khớp 100% `API_CONTRACT.md` Mục 6)*:
   - **Query Params:** `branchId?`, `departmentId?`, `employeeId?`, `startDate` (`YYYY-MM-DD`), `endDate` (`YYYY-MM-DD`, tối đa 62 ngày), `status?`, `missingCheckoutOnly?: boolean` (bộ lọc cực tiện cho Quản lý tìm nhanh các dòng quên quẹt giờ ra!), `page`, `limit`.
   - **Phân quyền Cô lập Dữ liệu:**
     - `owner`: Xem toàn công ty hoặc lọc theo từng chi nhánh.
     - `manager` / `accountant`: Chỉ xem được dữ liệu thuộc các chi nhánh mình được cấp quyền trong `userBranchRoles`.
     - `staff`: Hệ thống tự động ép cứng `employeeId = actor.employeeId` — nhân viên chỉ xem được bảng công của chính mình, tuyệt đối không xem được bảng công của đồng nghiệp.
2. **`GET /api/v1/attendance/daily-summaries/:summaryId`**:
   - Trả chi tiết 1 dòng tổng hợp công kèm danh sách các sự kiện gốc `attendanceEvents` của ca/ngày đó và toàn bộ lịch sử `adjustments` (`beforeSnapshot` / `afterSnapshot`) để hiển thị timeline đối soát trên Web Admin.
3. **`GET /api/v1/attendance/events`**:
   - Tra cứu nhật ký sự kiện thô (`attendance_events`) phân trang theo chi nhánh, nhân sự, khoảng ngày, loại phương thức (`face_id` / `pin_fallback` / `qr_fallback`) phục vụ thanh tra nội bộ.

---

### LUỒNG A6 — QUẢN LÝ ĐIỀU CHỈNH / SỬA CÔNG (`POST /api/v1/attendance/adjustments`)

**Endpoint:** `POST /api/v1/attendance/adjustments` *(Khớp 100% `API_CONTRACT.md` Mục 6)*
- **Quyền truy cập:** `@Roles(BranchRole.owner, BranchRole.manager)` (thuộc phạm vi `branchId` của dòng công).
- **Quy tắc chống xung đột lợi ích:** `manager` **không được tự điều chỉnh công cho hồ sơ nhân sự của chính mình** (`summary.employeeId === actor.employeeId` ➔ chặn `403 ERR_FORBIDDEN_ROLE`, bắt buộc cấp trên hoặc `owner` duyệt).

**Request Payload (`AdjustAttendanceDto` — `dto/adjust-attendance.dto.ts`):**
```json
{
  "summaryId": "summary-uuid-123",
  "firstCheckIn": "2026-12-10T01:00:00.000Z",
  "lastCheckOut": "2026-12-10T10:00:00.000Z",
  "actualWorkHours": 8.0,
  "overtimeHours": 0.0,
  "lateMinutes": 0,
  "earlyLeaveMinutes": 0,
  "status": "present",
  "reason": "Nhân viên đi gặp khách hàng buổi chiều về thẳng, có xác nhận của Trưởng bộ phận"
}
```
*(Hỗ trợ tạo mới dòng tổng hợp để điều chỉnh bổ sung nếu ngày đó nhân viên quên chấm cả vào lẫn ra chưa có `summaryId` bằng cách truyền `{ employeeId, date, shiftId?, ... }` hoặc truyền trực tiếp `summaryId` khi đã có dòng công).*

**Trình tự Giao dịch Nguyên tử (`withAdvisoryLock`):**
1. Đọc dòng `DailyAttendanceSummary` (hoặc khởi tạo khung nếu bổ sung công ngày vắng) và xác thực phạm vi chi nhánh của người gọi.
2. **Kiểm tra Khóa sổ Kỳ công (`AttendancePeriodLock`):**
   - Rút ra `period = "YYYY-MM"` từ `summary.date`.
   - Nếu `(summary.branchId, period)` đã bị khóa sổ ➔ **chặn cứng `403 ERR_PERIOD_LOCKED`** (*"Kỳ công tháng này đã khóa sổ, không thể chỉnh sửa dữ liệu chấm công."*).
3. **Chụp ảnh dữ liệu Trước và Sau (`Snapshot`):**
   - `beforeSnapshot`: Lưu nguyên vẹn `{ firstCheckIn, lastCheckOut, actualWorkHours, lateMinutes, earlyLeaveMinutes, overtimeHours, status }` trước khi sửa.
   - Nếu Quản lý truyền mốc `firstCheckIn` / `lastCheckOut` mà không ép cứng `actualWorkHours`: hệ thống tự chạy lại công thức chuẩn của Luồng A4 để tính ra số giờ và phút trễ chính xác; nếu Quản lý truyền tường minh `actualWorkHours` / `overtimeHours` / `status` thì áp dụng đúng giá trị Quản lý chốt (kiểm tra `0 <= actualWorkHours <= 24`, `0 <= overtimeHours <= 16`).
   - `afterSnapshot`: Lưu toàn bộ trạng thái mới.
4. **Thực thi 3 thao tác ghi nguyên tử (Cấm đụng vào sự kiện gốc cũ):**
   - `UPDATE` dòng `DailyAttendanceSummary` với số liệu mới + `rebuiltAt = nowUtc()`.
   - `INSERT` vào `attendance_adjustments` (`tenantId`, `summaryId`, `adjustedBy: actor.userId`, `reason`, `beforeSnapshot`, `afterSnapshot`).
   - `INSERT` 1 dòng bất biến vào `attendance_events` với `eventType = 'manager_adjust'`, **`method = 'manual'`** (giá trị enum bổ sung theo quyết định D6 tại `LEAVE_MODULE.md` Mục 6.2 — trước đó tạm mượn `pin_fallback`), `idempotencyKey = "adj:" + adjustment.id`, `occurredAt = nowUtc()`, `payload = { adjustmentId: adjustment.id, adjustedBy: actor.userId, reason }`.

---

### LUỒNG A7 — KHÓA SỔ & MỞ KHÓA KỲ CÔNG (`AttendancePeriodLock`)

Thực thi quy tắc đóng băng dữ liệu công & lương (`BUSINESS_RULES.md` Mục 5.2):

1. **`GET /api/v1/attendance/period-locks`**:
   - Quyền: `@Roles(owner, manager, accountant)`. Lọc theo `branchId`, năm để hiển thị trạng thái các tháng đã chốt sổ trên Web Admin.
2. **`POST /api/v1/attendance/period-locks`** (`LockPeriodDto` — `dto/lock-period.dto.ts`):
   - Quyền: `@Roles(owner, manager, accountant)` (đúng chi nhánh).
   - Payload: `{ branchId, period: "2026-12", note?: "Chốt sổ công tháng 12 chuyển tính lương" }`.
   - Kiểm tra định dạng `period` chuẩn `^\d{4}-(0[1-9]|1[0-2])$`. Không cho khóa kỳ công của tháng tương lai chưa bắt đầu.
   - Ghi vào `attendance_period_locks` (nếu đã khóa sẵn trả `409 ERR_CONFLICT`).
3. **`DELETE /api/v1/attendance/period-locks/:lockId`** (Mở khóa khẩn cấp):
   - Quyền: **Chỉ duy nhất `@Roles(BranchRole.owner)`**!
   - **Ràng buộc liên phân hệ:** Nếu bảng lương của `(branchId, period)` đã chốt cứng `PayrollStatus.locked` (`BUSINESS_RULES.md` Mục 5.2) thì **cấm mở khóa kỳ công** (`403 ERR_PERIOD_LOCKED`).
   - **Cách cài đặt thực tế (không phụ thuộc vòng):** `attendance` không được đọc bảng `payroll_records` của module khác (`TECH_RULES.md` Mục 2.1), nên dùng 2 lớp chặn:
     1. Khóa do Phân hệ Lương tạo qua `ensurePeriodLockedForPayroll(...)` được gắn nhãn `[PAYROLL_LOCKED]` trong `note` ➔ không thể mở.
     2. `AttendanceSummaryService.registerPeriodUnlockGuard(fn)` — `PayrollModule` đăng ký hàm kiểm tra `payroll_records` khi khởi động. **Lớp này chỉ có hiệu lực khi Phân hệ 8 được cài đặt.**

---

### LUỒNG A8 — API NỘI BỘ EXPORT CHO PHÂN HỆ NGHỈ PHÉP (`leave`) & TÍNH LƯƠNG (`payroll`)

`AttendanceModule` export cả `AttendanceService` và `AttendanceSummaryService` với các phương thức giao tiếp nội bộ sạch (tuân thủ `TECH_RULES.md` Mục 2.1 — Module khác không chọc thẳng vào bảng Prisma của `attendance`):

| Phương thức Export | Phân hệ gọi | Mục đích nghiệp vụ |
| :--- | :--- | :--- |
| `assertPeriodUnlocked(tenantId, branchId, dateOrPeriod)` | `leave`, `payroll` | Chặn duyệt/sửa/hủy đơn nghỉ phép hoặc tính lại lương nháp nếu kỳ `"YYYY-MM"` đã khóa (`403 ERR_PERIOD_LOCKED`) |
| `syncApprovedLeaveSummaries(...)` | `leave` | Khi đơn nghỉ phép được duyệt, tự động cập nhật/tạo dòng `DailyAttendanceSummary` các ngày nghỉ sang `status = 'leave'` |
| `ensurePeriodLockedForPayroll(tenantId, branchId, period, actorUserId, tx?)` | `payroll` | Khi Kế toán/Owner chốt cứng bảng lương (`PayrollStatus.locked`), tự động khóa luôn kỳ công `(branchId, period)` |
| `getPeriodSummariesForPayroll(tenantId, branchId, period)` | `payroll` | Trả dữ liệu tổng hợp công chuẩn xác trong kỳ (tổng giờ làm, tổng giờ OT, tổng phút đi trễ/về sớm, số ngày công/nghỉ lễ/phép, bao gồm cả giờ đi làm hỗ trợ ở chi nhánh khác của nhân sự thuộc `homeBranchId`!) |

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 9 FILE (`backend/src/modules/attendance/`)

Giữ nguyên 100% cấu trúc 9 file tiêu chuẩn của dự án, không sinh file rác:

| File | Trách nhiệm chi tiết |
| :--- | :--- |
| [`dto/checkin-event.dto.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/dto/checkin-event.dto.ts) | `VerifyFaceAttendanceDto` (A1), `IssueFallbackCodeDto` & `FallbackCheckinDto` (A2), `FilterAttendanceEventDto` (A5) |
| [`dto/sync-offline-batch.dto.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/dto/sync-offline-batch.dto.ts) | `OfflineAttendanceEventItemDto`, `SyncOfflineBatchDto` (A3 — giới hạn mảng 1..100 phần tử) |
| [`dto/adjust-attendance.dto.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/dto/adjust-attendance.dto.ts) | `AdjustAttendanceDto` (A6), `FilterDailySummaryDto` (A5) |
| [`dto/lock-period.dto.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/dto/lock-period.dto.ts) | `LockPeriodDto`, `FilterPeriodLockDto` (A7) |
| [`attendance.controller.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/attendance.controller.ts) | Các API sự kiện tại `/api/v1/attendance`: `POST /verify-face` (A1), `POST /fallback-codes` & `POST /fallback-code` (A2), `POST /sync-offline-batch` (A3), `GET /events` (A5) |
| [`attendance-summary.controller.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/attendance-summary.controller.ts) | Các API tổng hợp & khóa sổ tại `/api/v1/attendance`: `GET /daily-summaries`, `GET /daily-summaries/:summaryId` (A5), `POST /adjustments` (A6), `GET /period-locks`, `POST /period-locks`, `DELETE /period-locks/:lockId` (A7) |
| [`attendance.service.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/attendance.service.ts) | Giao diện `IVerificationStrategy` + 3 lớp Strategy (`Face`, `PinFallback`, `QrFallback`), kiểm tra Geofencing, Cooldown 60s, Brute-force PIN trên Redis, ghi `AttendanceEvent` bất biến và đẩy job vào BullMQ |
| [`attendance-summary.service.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/attendance-summary.service.ts) | BullMQ `@Processor(QUEUE_NAMES.ATTENDANCE_SUMMARY)`, thuật toán tổng hợp công ngày (ca chuẩn/gãy/qua đêm + `withAdvisoryLock`), điều chỉnh công `AttendanceAdjustment`, khóa kỳ công `AttendancePeriodLock` và các hàm nội bộ cho `leave`/`payroll` |
| [`attendance.module.ts`](file:///D:/face-shift-system/backend/src/modules/attendance/attendance.module.ts) | Import `TenantModule`, `EmployeeModule`, `BiometricModule`, `ShiftModule`; đăng ký 2 Controller + 2 Service/Worker; **export `AttendanceService`, `AttendanceSummaryService`** |

---

## 5. ĐỐI CHIẾU DATABASE & PHÂN TÍCH 8 TRƯỜNG HỢP BIÊN THỰC TẾ (EDGE CASES)

### 5.1. Đối chiếu Schema Database (`schema.prisma`)
- Toàn bộ **5 bảng** (`attendance_events`, `attendance_fallback_codes`, `daily_attendance_summaries`, `attendance_adjustments`, `attendance_period_locks`) và **3 enum** (`AttendanceEventType`, `AttendanceMethod`, `AttendanceSummaryStatus`) trong `schema.prisma` đã **đầy đủ 100% cột và chỉ mục cần thiết** — **không cần tạo thêm bảng hay sửa migration SQL**.

### 5.2. Phân tích 8 Kịch bản Thực tế & Cơ chế Khóa Chặt Logic

| # | Kịch bản thực tế / Gian lận tiềm ẩn | Cách hệ thống xử lý dứt điểm |
| :---: | :--- | :--- |
| **1** | **Nhân viên đứng nán lại trước Kiosk đọc thông báo bị quét lần 2 sau 3 giây** (khiến hệ thống hiểu nhầm vừa Check-out sau 3 giây làm việc) | Khóa Redis `attendance:cooldown:{tenantId}:{employeeId}` trong **60 giây** ngay sau lượt chấm thành công; mọi lượt quét lặp trong 60s bị chặn `429 ERR_TOO_MANY_REQUESTS` mà không sinh bản ghi `check_out` giả. |
| **2** | **Nhân viên quẹt Check-in lúc 08:00 sáng rồi lẻn về nhà không Check-out**, sáng hôm sau 08:00 đến quẹt tiếp | Ngưỡng `tenantSettings.autoClockoutHours` (mặc định 12h) đóng băng hiệu lực của phiên mở quá hạn: sáng hôm sau quẹt thẻ bắt buộc mở `check_in` cho ngày mới; còn ngày hôm qua giữ `lastCheckOut = null, actualWorkHours = 0` để báo Quản lý kiểm tra thiếu giờ ra (chống ăn gian 8h công khống). |
| **3** | **Nhân viên có ca 08:00–17:00 nhưng cố tình đến từ 07:05 quẹt thẻ ngồi ăn sáng** để lấy 55 phút Tăng ca (`overtimeHours`) | Mốc bắt đầu tính giờ công trong ca chuẩn lấy `max(firstCheckIn, shift.startTime)` — đến sớm được ghi nhận `lateMinutes = 0` nhưng không biến giờ ngồi chờ trước ca thành giờ Tăng ca ảo! |
| **4** | **Ca qua đêm (`22:00` ngày 31/12 ➔ `06:00` sáng 01/01 năm sau)** vắt ngang qua cả nửa đêm lẫn ranh giới 2 tháng | Hạch toán theo `shift.startTime` tại `branch.timezone` ➔ toàn bộ ca nằm gọn trong ngày `31/12` (kỳ công `2026-12`), không bị cắt đôi sang tháng `01` năm sau. |
| **5** | **Ca gãy trong ngành F&B / Bán lẻ:** 1 nhân viên làm Ca Sáng (`06:00–10:00`) và Ca Tối (`18:00–22:00`) trong cùng 1 ngày | Mỗi ca có `shiftId` riêng biệt; `DailyAttendanceSummary` tách 2 dòng theo `(employeeId, date, shiftId)` nên tính độc lập phút đi trễ, giờ làm của từng ca mà không gộp nhầm khoảng nghỉ 8 tiếng ở giữa thành giờ làm việc! |
| **6** | **Nhân viên Chi nhánh Hà Nội được điều sang hỗ trợ Chi nhánh khác 1 ngày** (hoặc tự ý sang chi nhánh khác quẹt đại) | Đối chiếu qua `ShiftService.findMatchingShiftForAttendance` tại `kiosk.branchId`: có ca hỗ trợ đã duyệt ➔ chấm công bình thường; không có ca ➔ chặn cứng `403 ERR_FORBIDDEN_ROLE`. |
| **7** | **Kẻ gian đứng trước Kiosk thử nhập mò mã PIN 6 số của nhân viên khác** | Bộ đếm trượt Redis chặn ngay khi sai quá **5 lần trong 60 giây**, khóa tính năng nhập mã dự phòng của Kiosk trong **5 phút** (`429 ERR_TOO_MANY_REQUESTS`). |
| **8** | **Kiosk mất mạng 2 ngày mới kết nối lại, đẩy lô đồng bộ chứa sự kiện thuộc tháng trước vừa bị Kế toán khóa sổ lương** | Vòng lặp đồng bộ kiểm tra `AttendancePeriodLock` cho từng sự kiện: các sự kiện thuộc tháng đã khóa bị từ chối với mã `ERR_PERIOD_LOCKED`, các sự kiện thuộc tháng hiện tại vẫn được ghi nhận bình thường mà không làm gãy cả gói đồng bộ. |
