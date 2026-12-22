# ĐẶC TẢ PHÂN HỆ 5 [TRỌNG TÂM]: KHUNG CA & XOAY CA LINH HOẠT (SHIFT & SCHEDULING MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/shift/` ⟷ WEB ADMIN & WEB PORTAL NHÂN VIÊN (REACTJS)

> [!IMPORTANT]
> Đây là **phân hệ trọng tâm bậc nhất** của hệ thống, giải quyết bài toán cốt lõi của mô hình bán lẻ, F&B, chuỗi cửa hàng: ca gãy, ca qua đêm (`is_overnight`), nhân viên đăng ký lịch rảnh hàng tuần có giờ khóa sổ (`Cut-off Gate`), thuật toán xếp ca tự động công bằng (`Auto-Scheduler`), đổi ca 3 bước nguyên tử và điều phối mượn nhân sự liên chi nhánh. Tài liệu bám sát 100% `API_CONTRACT.md` (Mục 3, 6), `BUSINESS_RULES.md` (Mục 2), `TECH_RULES.md` (Mục 2, 4.4, 5.4) và `backend/prisma/schema.prisma` (dòng 463–582).

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã luồng | Tên luồng nghiệp vụ | Endpoint chính | Controller phụ trách | Quyền truy cập |
| :--- | :--- | :--- | :--- | :--- |
| **S1** | Quản lý Khung ca mẫu (Ca chuẩn, Ca gãy, Ca qua đêm) | `GET`, `POST`, `PATCH`, `DELETE /api/v1/shifts/templates...` | `ShiftTemplateController` | Xem: Mọi role; Ghi: `owner`, `manager` |
| **S2** | Nhân viên đăng ký Lịch rảnh tuần & Kiểm tra Giờ chốt (`Cut-off`) | `POST`, `GET`, `DELETE /api/v1/shifts/availabilities...` | `AvailabilityController` | `staff` (tự nộp trước giờ chốt), `owner`, `manager` |
| **S3** | Xem Ma trận Lịch phân ca (Calendar tuần/tháng) | `GET /api/v1/shifts/calendar` | `ShiftScheduleController` | Mọi role (`staff` xem lịch chi nhánh / cá nhân) |
| **S4** | Xếp ca Thủ công & Kiểm tra 4 Ràng buộc cứng + Advisory Lock | `POST /api/v1/shifts` | `ShiftScheduleController` | `owner`, `manager` (đúng chi nhánh) |
| **S5** | Thuật toán Xếp ca Tự động (`Auto-Scheduler` có chế độ `dryRun`) | `POST /api/v1/shifts/auto-generate` | `ShiftScheduleController` | `owner`, `manager` (đúng chi nhánh) |
| **S6** | Vòng đời Ca làm việc: Công bố (`publish`), Xác nhận (`confirm`), Hủy (`cancel`) | `PATCH /api/v1/shifts/publish`, `/:shiftId/confirm`, `/:shiftId/cancel` | `ShiftScheduleController` | Công bố/Hủy: `owner`, `manager`; Xác nhận: `staff` |
| **S7** | Quy trình Đổi ca / Nhường ca 3 bước nguyên tử | `GET`, `POST`, `PATCH /api/v1/shifts/swap-requests...` | `ShiftSwapController` | Tạo/Đồng ý: `staff`; Duyệt cuối: `owner`, `manager` |
| **S8** | Mượn & Điều động Nhân sự hỗ trợ liên chi nhánh | `GET`, `POST`, `PATCH /api/v1/shifts/branch-supports...` | `BranchSupportController` | `owner`, `manager` (chi nhánh xin & chi nhánh cấp) |
| **S9** | API nội bộ cho Phân hệ Chấm công & Tính lương | *(Hàm export từ `ShiftService`)* | `ShiftService` | Nội bộ Backend (`attendance`, `leave`, `payroll`) |

---

## 1. KIẾN TRÚC DỮ LIỆU & QUY TẮC THỜI GIAN CỐT LÕI

### 1.1. Sơ đồ 5 Thực thể Phân hệ Ca (`schema.prisma` dòng 463–582)

```mermaid
erDiagram
    BRANCH ||--o{ SHIFT_TEMPLATE : "định nghĩa khung ca mẫu"
    EMPLOYEE ||--o{ EMPLOYEE_AVAILABILITY : "đăng ký lịch rảnh"
    SHIFT_TEMPLATE |o--o{ SHIFT : "sinh ra các ca thực tế"
    EMPLOYEE ||--o{ SHIFT : "được phân công ca"
    BRANCH ||--o{ SHIFT : "branch_id (nơi làm) & home_branch_id (chi nhánh gốc)"
    SHIFT ||--o{ SHIFT_SWAP_REQUEST : "requestor_shift_id / target_shift_id"
    BRANCH ||--o{ BRANCH_SUPPORT_REQUEST : "requesting & providing"

    SHIFT_TEMPLATE {
        uuid id PK
        uuid tenant_id
        uuid branch_id FK
        string name "VD: Ca Sáng, Ca Đêm"
        string code "Unique theo branch_id"
        time start_time "HH:mm (@db.Time)"
        time end_time "HH:mm (@db.Time)"
        boolean is_overnight "Ca vắt qua 00:00 sang hôm sau"
        int break_duration_minutes "Phút nghỉ giữa ca"
        int allow_late_minutes "Phút ân hạn đi trễ"
        int allow_early_leave_minutes "Phút ân hạn về sớm"
        int min_employees "Định biên tối thiểu"
        int max_employees "nullable = không giới hạn"
        timestamptz deleted_at "Soft Delete"
    }
    EMPLOYEE_AVAILABILITY {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid employee_id FK
        date date "YYYY-MM-DD"
        time start_time "HH:mm"
        time end_time "HH:mm"
        boolean is_available "true = rảnh, false = bận"
        string note
    }
    SHIFT {
        uuid id PK
        uuid tenant_id
        uuid branch_id "Chi nhánh thực tế đứng làm"
        uuid home_branch_id "Chi nhánh gốc của nhân sự"
        uuid employee_id FK
        uuid shift_template_id FK "nullable (ca tùy chỉnh)"
        timestamptz start_time "Mốc UTC tuyệt đối"
        timestamptz end_time "Mốc UTC tuyệt đối"
        enum status "draft | published | confirmed | completed | cancelled"
        uuid confirmed_by
    }
    SHIFT_SWAP_REQUEST {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid requestor_id
        uuid requestor_shift_id
        uuid target_employee_id
        uuid target_shift_id "nullable = nhờ làm thay 1 chiều"
        string status "pending | peer_approved | approved | rejected | cancelled"
        uuid approved_by
    }
    BRANCH_SUPPORT_REQUEST {
        uuid id PK
        uuid tenant_id
        uuid requesting_branch_id "Chi nhánh thiếu người"
        uuid providing_branch_id "Chi nhánh cho mượn người"
        uuid shift_template_id
        date work_date
        int quantity
        string status "pending | fulfilled | rejected"
        uuid assigned_employee_id
    }
```

### 1.2. Quy ước Lưu trữ Giờ (`@db.Time`), Ngày (`@db.Date`) và Mốc UTC (`@db.Timestamptz`)
Đây là điểm kỹ thuật cực kỳ quan trọng để không bao giờ xảy ra lệch múi giờ trên PostgreSQL / Prisma:

1. **Cột `startTime`, `endTime` của `ShiftTemplate` và `EmployeeAvailability` (`@db.Time(6)`):**
   - Chỉ mang ý nghĩa **giờ địa phương của chi nhánh** dạng `"HH:mm"` (ví dụ `"08:00"`, `"22:00"`).
   - Khi lưu qua Prisma vào kiểu `@db.Time(6)`, hệ thống chuẩn hóa về mốc cố định `new Date("1970-01-01THH:mm:00.000Z")`; khi đọc ra chuyển ngược lại chuỗi `"HH:mm"` bằng `.toISOString().slice(11, 16)`.
2. **Cột `startTime`, `endTime` của bảng `Shift` (`@db.Timestamptz(6)`):**
   - Là **thời điểm thực tế tuyệt đối theo UTC** sau khi đã kết hợp `workDate` + `HH:mm` + `branch.timezone` + cờ `isOvernight` qua hàm `resolveShiftWindowUtc` (đã viết sẵn trong `src/common/utils/date-time.util.ts`)!
   - **Ví dụ Ca qua đêm (`isOvernight = true` — `BUSINESS_RULES.md` Mục 2.2):**
     - Chi nhánh Hà Nội (`Asia/Ho_Chi_Minh`, UTC+7), ngày làm việc `2026-12-10`, khung ca `22:00` – `06:00` (`isOvernight = true`):
     - `Shift.startTime` = `2026-12-10T15:00:00.000Z` (tức 22:00 tối 10/12 giờ VN).
     - `Shift.endTime` = `2026-12-10T23:00:00.000Z` (tức 06:00 sáng 11/12 giờ VN).
     - Ngày hạch toán công (`Business Date`) luôn tính theo ngày của `startTime` theo múi giờ chi nhánh (`2026-12-10`).

---

## 2. BỐN RÀNG BUỘC CỨNG BẤT DI BẤT DỊCH KHI XẾP CA / ĐỔI CA (`HARD CONSTRAINTS`)

Mọi thao tác sinh ca mới hoặc hoán đổi nhân sự (Xếp thủ công **S4**, Xếp tự động **S5**, Duyệt đổi ca **S7**, Cử người hỗ trợ liên chi nhánh **S8**) đều **BẮT BUỘC** đi qua cùng một bộ kiểm tra `validateShiftAssignment(...)`:

| # | Ràng buộc cứng | Quy tắc kiểm tra chi tiết | Mã lỗi chuẩn (`API_CONTRACT.md`) |
| :---: | :--- | :--- | :--- |
| **HC1** | **Nhân sự đang hoạt động** | `employee.deletedAt === null` và `employee.status IN ('active', 'probation')` (`BUSINESS_RULES.md` 2.4). | `400 ERR_EMPLOYEE_NOT_ACTIVE` |
| **HC2** | **Chống trùng ca toàn công ty** | Kiểm tra trên **mọi chi nhánh** trong cùng `tenantId` (bao gồm cả ca gốc lẫn ca đi hỗ trợ chi nhánh khác), với các ca có `status !== 'cancelled'`: không được có bất kỳ ca nào giao nhau `startA < endB && startB < endA`. | `409 ERR_SHIFT_OVERLAP` |
| **HC3** | **Khoảng nghỉ tối thiểu 8 tiếng** | Giữa thời điểm kết thúc ca liền trước và thời điểm bắt đầu ca liền sau của cùng 1 nhân sự phải cách nhau **tối thiểu 8 giờ (`>= 480 phút`)** (`BUSINESS_RULES.md` 2.4). | `400 ERR_SHIFT_REST_PERIOD` |
| **HC4** | **Trần định biên ca (`maxEmployees`) + Advisory Lock** | Khóa giao dịch mức RAM bằng `PrismaService.withAdvisoryLock` theo khóa slot ca. Nếu `shiftTemplate.maxEmployees !== null` và số nhân viên hiện có trong slot (`status !== 'cancelled'`) đã `>= maxEmployees` ➔ từ chối. | `409 ERR_SHIFT_MAX_CAPACITY` |

> [!WARNING]
> **Chống Deadlock khi khóa đồng thời 2 nhân sự / 2 ca (Luồng Đổi ca S7):**
> Khi hoán đổi ca giữa Nhân viên A và Nhân viên B, hệ thống luôn **sắp xếp danh sách khóa `lockKey` theo thứ tự bảng chữ cái (`sort()`)** trước khi gọi `pg_advisory_xact_lock`, đảm bảo 2 giao dịch đổi ca chéo cùng lúc không bao giờ gây Deadlock trên PostgreSQL!

---

## 3. CHI TIẾT TỪNG LUỒNG NGHIỆP VỤ

### LUỒNG S1 — QUẢN LÝ KHUNG CA MẪU (`ShiftTemplateController` — `/api/v1/shifts/templates`)

1. **`GET /api/v1/shifts/templates`** *(Đã có trong `API_CONTRACT.md` Mục 6)*:
   - Quyền: Mọi role đã đăng nhập (lọc theo `branchId`, `deletedAt: null`).
2. **`POST /api/v1/shifts/templates`** (`CreateShiftTemplateDto`):
   - Quyền: `@Roles(owner, manager)` (đúng chi nhánh).
   - Các trường: `branchId`, `name`, `code` (`trim().toUpperCase()`), `startTime` (`"HH:mm"`), `endTime` (`"HH:mm"`), `isOvernight` (mặc định tự suy luận `true` nếu `endTime <= startTime`), `breakDurationMinutes` (`>= 0`), `allowLateMinutes` (`>= 0`), `allowEarlyLeaveMinutes` (`>= 0`), `minEmployees` (`>= 1`), `maxEmployees` (`null` hoặc `>= minEmployees`).
   - Kiểm tra logic thời lượng ca:
     - Nếu `isOvernight === false` thì `endTime` phải lớn hơn `startTime`.
     - Tổng thời lượng ca phải `> breakDurationMinutes` và `<= 16 giờ` (tránh nhập nhầm ca dài 24h).
     - Kiểm tra trùng `(branchId, code)` kể cả bản ghi đã xóa mềm (`409 ERR_CONFLICT`).
3. **`PATCH /api/v1/shifts/templates/:templateId`**:
   - Quyền: `@Roles(owner, manager)`. Cập nhật thông số mẫu ca (các ca `Shift` đã tạo trước đó vẫn giữ nguyên mốc `startTime`/`endTime` độc lập nên không làm sai lệch lịch sử công!).
4. **`DELETE /api/v1/shifts/templates/:templateId`**:
   - Quyền: `@Roles(owner, manager)`. Xóa mềm `deletedAt = nowUtc()`.

---

### LUỒNG S2 — ĐĂNG KÝ LỊCH RẢNH & CỔNG KHÓA SỔ (`AvailabilityController` — `/api/v1/shifts/availabilities`)

1. **`POST /api/v1/shifts/availabilities`** *(Đã có trong `API_CONTRACT.md` Mục 6)*:
   - Cho phép gửi **1 khung hoặc mảng nhiều khung lịch rảnh trong tuần** (`RegisterAvailabilityDto`) để nhân viên bấm *"Lưu lịch rảnh tuần tới"* gọn trong 1 lần gọi!
   - **Quy tắc Cổng Khóa Sổ (`Cut-off Gate` — `BUSINESS_RULES.md` Mục 2.3):**
     - Mỗi tuần làm việc tính từ **Thứ Hai (`00:00`) đến Chủ Nhật (`23:59`)** theo múi giờ chi nhánh (`branch.timezone`).
     - Để nộp/sửa lịch rảnh cho tuần bắt đầu vào Thứ Hai ngày $M$, hạn chót (`cutoffInstant`) nằm ở **tuần liền trước đó** tại ngày `branch.availabilityCutoffDay` (`0` = CN, `1` = T2 ... `6` = T7) và giờ `branch.availabilityCutoffTime` (ví dụ Thứ 7 tuần trước lúc `18:00`).
     - Nếu người gọi là `staff` và thời điểm hiện tại trên Server (`nowUtc()`) **đã vượt qua `cutoffInstant`** (hoặc ngày đăng ký là ngày trong quá khứ) ➔ **chặn ngay với mã lỗi `400 ERR_CUTOFF_TIME_PASSED`** (*"Đã quá hạn chốt nộp lịch rảnh cho tuần này."*).
     - *(Riêng `owner` / `manager` được phép ghi bổ sung lịch rảnh hộ nhân viên mới vào làm mà không bị chặn bởi Cut-off).*
   - Nếu nhân viên nộp lại lịch rảnh cho cùng ngày `date`: hệ thống thay thế sạch các khung rảnh cũ của ngày đó bằng danh sách mới trong 1 Transaction để không bị trùng dòng.
2. **`GET /api/v1/shifts/availabilities`**:
   - `staff`: xem lịch rảnh của chính mình theo khoảng `startDate` – `endDate`.
   - `owner` / `manager`: xem toàn bộ lịch rảnh của nhân viên trong chi nhánh để làm căn cứ xếp ca.
3. **`DELETE /api/v1/shifts/availabilities/:availabilityId`**:
   - Nhân viên xóa khung lịch rảnh của mình (cũng áp dụng kiểm tra `ERR_CUTOFF_TIME_PASSED`).

---

### LUỒNG S3 — XEM MA TRẬN LỊCH CA (`GET /api/v1/shifts/calendar`)

- **Endpoint:** `GET /api/v1/shifts/calendar` *(Đã có trong `API_CONTRACT.md` Mục 6)*
- **Query Params:** `branchId` (tùy chọn với `staff`/`owner`), `startDate` (`YYYY-MM-DD`), `endDate` (`YYYY-MM-DD`, giới hạn tối đa 62 ngày mỗi lần tải để bảo vệ hiệu năng), `employeeId` (tùy chọn), `status` (tùy chọn).
- **Quy tắc hiển thị thông minh theo Vai trò:**
  - `owner` / `manager` / `accountant`: Thấy toàn bộ các ca (kể cả ca nháp `draft` đang xếp dở) của chi nhánh trong khoảng ngày.
  - `staff`: Chỉ thấy các ca **đã công bố** (`status IN ('published', 'confirmed', 'completed')`) để nhân viên không nhìn thấy bảng nháp khi Quản lý chưa chốt xong!

---

### LUỒNG S4 — XẾP CA THỦ CÔNG (`POST /api/v1/shifts`)

- **Quyền:** `@Roles(owner, manager)` (đúng chi nhánh).
- **Đầu vào:** `{ branchId, employeeId, shiftTemplateId, workDate, status? }` (hoặc truyền giờ tùy chỉnh `customStartTime`, `customEndTime`, `isOvernight` nếu là ca đột xuất không theo mẫu).
- **Xử lý:**
  1. Quy đổi `(workDate, startTime, endTime, isOvernight, branch.timezone)` ra `(startUtc, endUtc)`.
  2. Chạy trong `withAdvisoryLock`: kiểm tra đủ **4 Ràng buộc cứng (HC1–HC4)**.
  3. Tạo bản ghi `Shift` với `branchId`, `homeBranchId = employee.branchId`, `status = dto.status ?? ShiftStatus.draft`.

---

### LUỒNG S5 — THUẬT TOÁN XẾP CA TỰ ĐỘNG (`POST /api/v1/shifts/auto-generate`)

**Endpoint:** `POST /api/v1/shifts/auto-generate` *(Đã có trong `API_CONTRACT.md` Mục 6)*
- **Quyền:** `@Roles(owner, manager)`
- **Request (`AutoScheduleDto` — `dto/auto-schedule.dto.ts`):**
  ```json
  {
    "branchId": "branch-uuid",
    "startDate": "2026-12-07",
    "endDate": "2026-12-13",
    "shiftTemplateIds": ["tpl-morning-uuid", "tpl-evening-uuid"],
    "dryRun": true
  }
  ```
  *(Khoảng ngày tối đa 31 ngày mỗi lần chạy; nếu không truyền `shiftTemplateIds` thì lấy toàn bộ khung ca đang hoạt động của chi nhánh).*

**Thuật toán Tham lam Có Trọng số Công bằng (Fairness-Weighted Greedy Scheduling):**

```mermaid
flowchart TD
    A["Nhận yêu cầu Auto-Schedule (branchId, startDate..endDate, dryRun)"] --> B["Tải danh sách Khung ca, Nhân viên active/probation, Ca đã có & Lịch rảnh"]
    B --> C["Duyệt từng ngày D trong startDate..endDate (bỏ qua weeklyOffDays của chi nhánh)"]
    C --> D["Duyệt từng ShiftTemplate theo thứ tự giờ bắt đầu"]
    D --> E["Tính số slot còn thiếu = minEmployees - số ca đã xếp sẵn"]
    E --> F["Lọc ứng viên vượt qua HC2 (Không trùng ca) & HC3 (Nghỉ >= 8h)"]
    F --> G["Loại bỏ nhân sự đăng ký BẬN (isAvailable = false) giao với khung ca"]
    G --> H["Chấm điểm & Sắp xếp ứng viên:<br/>1. Có đăng ký RẢNH khớp trọn khung ca (ưu tiên số 1)<br/>2. Tổng số giờ đã xếp trong kỳ THẤP NHẤT (Round-Robin Fairness)"]
    H --> I["Chọn top ứng viên lấp vào slot & cập nhật bộ nhớ tạm (giờ tích lũy + lịch ca)"]
    I --> J{"dryRun === true?"}
    J -- "Có" --> K["Trả bản xem trước (Proposed Shifts + Slot thiếu người + Thống kê giờ/người)"]
    J -- "Không" --> L["Lưu hàng loạt các ca mới ở trạng thái draft trong Transaction"]
```

- **Giá trị thực tiễn của cờ `dryRun`:**
  - Trên Web Admin, Quản lý bấm **"Chạy thử xếp ca tự động (`dryRun: true`)"** ➔ màn hình vẽ ngay bảng ca đề xuất kèm cảnh báo *"Thứ Bảy Ca Tối đang thiếu 1 người do không ai đăng ký rảnh"*.
  - Quản lý thấy ưng ý bấm **"Áp dụng (`dryRun: false`)"** ➔ hệ thống tạo các ca ở trạng thái `draft`, Quản lý chỉnh tay vài ô nếu muốn rồi bấm **"Công bố lịch tuần (`publish`)"**!

---

### LUỒNG S6 — VÒNG ĐỜI CA LÀM VIỆC (`publish` ➔ `confirm` ➔ `cancel`)

```mermaid
stateDiagram-v2
    [*] --> draft : Tạo thủ công / Auto-generate
    draft --> published : Quản lý công bố lịch (PATCH /shifts/publish)
    published --> confirmed : Nhân viên bấm Xác nhận ca (PATCH /shifts/:id/confirm)
    draft --> cancelled : Quản lý hủy ca
    published --> cancelled : Quản lý hủy ca
    confirmed --> cancelled : Quản lý hủy ca (trước khi ca kết thúc)
    published --> completed : Hệ thống chốt công (Phân hệ 6)
    confirmed --> completed : Hệ thống chốt công (Phân hệ 6)
```

1. **Công bố lịch hàng loạt (`PATCH /api/v1/shifts/publish`):**
   - Quyền: `@Roles(owner, manager)`. Nhận `{ branchId, startDate, endDate }` ➔ chuyển toàn bộ ca `draft` trong khoảng đó sang `published`.
2. **Nhân viên xác nhận ca (`PATCH /api/v1/shifts/:shiftId/confirm`):**
   - Quyền: Nhân viên sở hữu ca đó (`shift.employeeId === user.employeeId`). Chuyển từ `published` sang `confirmed`, lưu `confirmedBy = user.userId`.
3. **Hủy ca (`PATCH /api/v1/shifts/:shiftId/cancel`):**
   - Quyền: `@Roles(owner, manager)`. Không xóa vật lý bản ghi (`TECH_RULES.md` 4.2), chuyển `status = 'cancelled'` và tự động hủy các đơn `ShiftSwapRequest` đang chờ của ca đó.

---

### LUỒNG S7 — QUY TRÌNH ĐỔI CA / NHƯỜNG CA 3 BƯỚC (`ShiftSwapController` — `/api/v1/shifts/swap-requests`)

Hỗ trợ trọn vẹn **cả 2 hình thức thực tế** (`BUSINESS_RULES.md` Mục 2.5):
- **Hình thức 1 — Nhường ca 1 chiều (`targetShiftId = null`):** Nhân viên A bận đột xuất, nhờ Nhân viên B đi làm thay ca của A.
- **Hình thức 2 — Hoán đổi ca 2 chiều (`targetShiftId != null`):** Nhân viên A (làm Ca Sáng) đổi với Nhân viên B (làm Ca Chiều).

**3 bước chặt chẽ:**
1. **Bước 1 — Nhân viên A tạo yêu cầu (`POST /api/v1/shifts/swap-requests`):**
   - Kiểm tra ca của A phải thuộc trạng thái `published` hoặc `confirmed` và chưa bắt đầu (`startTime > nowUtc()`).
   - Kiểm tra nhân viên B đang `active`/`probation` cùng chi nhánh (hoặc có ca `targetShiftId` hợp lệ).
   - **Kiểm tra sớm (Pre-check) HC2 & HC3:** Thử giả định sau khi đổi, nếu B bị trùng ca hoặc không đủ 8 tiếng nghỉ giữa ca (hoặc A bị vi phạm đối với ca của B) ➔ báo lỗi ngay từ lúc tạo đơn để không làm mất thời gian của đồng nghiệp và Quản lý!
   - Lưu đơn với `status = 'pending'`.
2. **Bước 2 — Đồng nghiệp B phản hồi (`PATCH /api/v1/shifts/swap-requests/:id/peer-respond`):**
   - Chỉ đúng `targetEmployeeId` mới được gọi (`accept: true | false`).
   - Nếu đồng ý ➔ chuyển `status = 'peer_approved'`. Nếu từ chối ➔ `status = 'rejected'`, `resolvedAt = nowUtc()`.
   - *(Người tạo A có thể tự hủy đơn qua `PATCH /:id/cancel` khi đơn chưa được Quản lý chốt).*
3. **Bước 3 — Quản lý duyệt cuối & Hoán đổi nguyên tử (`PATCH /api/v1/shifts/swap-requests/:id/approve` — khớp `API_CONTRACT.md` Mục 6):**
   - Quyền: `@Roles(owner, manager)` của chi nhánh. Nhận `{ approved: true | false }` (mặc định `true` nếu duyệt).
   - Chỉ duyệt được đơn đã ở trạng thái **`peer_approved`**!
   - Mở khóa `withAdvisoryLock` (theo thứ tự từ điển ID của 2 nhân sự để chống Deadlock):
     - Kiểm tra lại lần cuối: cả 2 nhân sự vẫn `active`/`probation`, ca chưa bị hủy và chưa diễn ra, **kiểm tra lại HC2 (Overlap) & HC3 (Nghỉ 8h)** cho cả A và B (phòng trường hợp trong lúc chờ duyệt một trong hai người vừa được xếp thêm ca khác!).
     - Cập nhật `requestorShift.employeeId = targetEmployeeId` (và `targetShift.employeeId = requestorId` nếu đổi 2 chiều).
     - Cập nhật đơn: `status = 'approved'`, `approvedBy = user.userId`, `resolvedAt = nowUtc()`.

---

### LUỒNG S8 — MƯỢN NHÂN SỰ HỖ TRỢ LIÊN CHI NHÁNH (`BranchSupportController` — `/api/v1/shifts/branch-supports`)

Giải quyết bài toán chuỗi cửa hàng: Chi nhánh Quận 1 (`requestingBranchId`) cuối tuần đông khách thiếu người, xin mượn người từ Chi nhánh Quận 3 (`providingBranchId`).

1. **Tạo phiếu yêu cầu hỗ trợ (`POST /api/v1/shifts/branch-supports`):**
   - Quyền: `@Roles(owner, manager)` của `requestingBranchId`.
   - Đầu vào (`CreateSupportRequestDto`): `{ requestingBranchId, providingBranchId, shiftTemplateId, workDate, quantity, reason }`.
   - Ràng buộc: `requestingBranchId !== providingBranchId`, cả 2 chi nhánh đang hoạt động cùng `tenantId`, `shiftTemplateId` thuộc `requestingBranchId`. Tạo bản ghi `status = 'pending'`.
2. **Chi nhánh bạn duyệt & cử nhân sự sang hỗ trợ (`PATCH /api/v1/shifts/branch-supports/:id/resolve`):**
   - Quyền: `@Roles(owner, manager)` của **`providingBranchId`** (chỉ quản lý chi nhánh cho mượn hoặc `owner` mới có quyền điều người của chi nhánh mình đi!).
   - Đầu vào: `{ action: 'fulfill' | 'reject', assignedEmployeeIds?: string[] }`.
   - Khi `action === 'fulfill'`:
     - Kiểm tra nhân sự được cử phải thuộc `providingBranchId` và đang `active`/`probation`.
     - Trong `withAdvisoryLock`: kiểm tra **đủ 4 Ràng buộc cứng HC1–HC4** cho từng nhân sự được cử (không trùng với ca ở chi nhánh nhà, nghỉ đủ 8 tiếng, không vượt `maxEmployees` của ca tại chi nhánh mượn).
     - Tạo bản ghi `Shift` với:
       - **`branchId = requestingBranchId`** (để nhân sự đó đến đúng Kiosk của chi nhánh mượn quẹt mặt chấm công hợp lệ!).
       - **`homeBranchId = providingBranchId`** (để cuối tháng Phân hệ Lương vẫn biết đây là nhân sự gốc của chi nhánh nào!).
       - `status = ShiftStatus.published`.
     - Cập nhật phiếu `status = 'fulfilled'`, `assignedEmployeeId = assignedEmployeeIds[0]`, `resolvedBy = user.userId`, `resolvedAt = nowUtc()`.

---

### LUỒNG S9 — API NỘI BỘ CHO PHÂN HỆ CHẤM CÔNG, NGHỈ PHÉP & LƯƠNG

`ShiftModule` export `ShiftService` cung cấp các hàm chuẩn cho các phân hệ kế tiếp:

| Phương thức trong `ShiftService` | Phân hệ sử dụng | Mục đích |
| :--- | :--- | :--- |
| `findMatchingShiftForAttendance(tenantId, branchId, employeeId, timestampUtc)` | `attendance` (Phân hệ 6) | Khi nhân viên quẹt mặt lúc `timestampUtc` tại Kiosk của `branchId`, tự động tìm ca làm việc phù hợp nhất (kể cả ca qua đêm và check-in sớm 60 phút) để gắn `shiftId` và tính số phút đi trễ / về sớm |
| `cancelFutureShiftsForTerminatedEmployee(tenantId, employeeId, fromUtc)` | Nội bộ / Nghỉ việc | Hủy các ca tương lai khi nhân sự nghỉ việc |
| `listCompletedOrPublishedShiftsInPeriod(tenantId, branchId, startUtc, endUtc)` | `attendance`, `payroll` | Đối chiếu ca kế hoạch với công thực tế |

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 12 FILE (`backend/src/modules/shift/`)

Giữ nguyên 100% cấu trúc 12 file đã tạo sẵn, không sinh thêm file ngoài cấu trúc:

| File | Trách nhiệm cụ thể |
| :--- | :--- |
| [`dto/create-shift-template.dto.ts`](file:///D:/face-shift-system/backend/src/modules/shift/dto/create-shift-template.dto.ts) | `CreateShiftTemplateDto`, `UpdateShiftTemplateDto`, `FilterShiftTemplateDto` (S1) |
| [`dto/register-availability.dto.ts`](file:///D:/face-shift-system/backend/src/modules/shift/dto/register-availability.dto.ts) | `AvailabilitySlotDto`, `RegisterAvailabilityDto`, `FilterAvailabilityDto` (S2) |
| [`dto/auto-schedule.dto.ts`](file:///D:/face-shift-system/backend/src/modules/shift/dto/auto-schedule.dto.ts) | `CreateManualShiftDto` (S4), `AutoScheduleDto` (S5), `FilterShiftCalendarDto` (S3), `PublishShiftsDto` (S6) |
| [`dto/create-swap-request.dto.ts`](file:///D:/face-shift-system/backend/src/modules/shift/dto/create-swap-request.dto.ts) | `CreateSwapRequestDto`, `PeerRespondSwapDto`, `ReviewSwapRequestDto`, `FilterSwapRequestDto` (S7) |
| [`dto/create-support-request.dto.ts`](file:///D:/face-shift-system/backend/src/modules/shift/dto/create-support-request.dto.ts) | `CreateSupportRequestDto`, `ResolveSupportRequestDto`, `FilterSupportRequestDto` (S8) |
| [`shift-template.controller.ts`](file:///D:/face-shift-system/backend/src/modules/shift/shift-template.controller.ts) | CRUD Khung ca mẫu `/api/v1/shifts/templates` (S1) |
| [`availability.controller.ts`](file:///D:/face-shift-system/backend/src/modules/shift/availability.controller.ts) | Đăng ký & tra cứu Lịch rảnh `/api/v1/shifts/availabilities` (S2) |
| [`shift-schedule.controller.ts`](file:///D:/face-shift-system/backend/src/modules/shift/shift-schedule.controller.ts) | Calendar, Xếp ca thủ công, Auto-generate, Publish, Confirm, Cancel `/api/v1/shifts/...` (S3, S4, S5, S6) |
| [`shift-swap.controller.ts`](file:///D:/face-shift-system/backend/src/modules/shift/shift-swap.controller.ts) | Đổi ca / Nhường ca 3 bước `/api/v1/shifts/swap-requests` (S7) |
| [`branch-support.controller.ts`](file:///D:/face-shift-system/backend/src/modules/shift/branch-support.controller.ts) | Mượn nhân sự liên chi nhánh `/api/v1/shifts/branch-supports` (S8) |
| [`shift.service.ts`](file:///D:/face-shift-system/backend/src/modules/shift/shift.service.ts) | Toàn bộ động cơ kiểm tra HC1–HC4, Cut-off Gate, Auto-Scheduler, Đổi ca & Hỗ trợ liên chi nhánh |
| [`shift.module.ts`](file:///D:/face-shift-system/backend/src/modules/shift/shift.module.ts) | Import `TenantModule`, `EmployeeModule`; khai báo 5 Controller + `ShiftService`; **export `ShiftService`** |

---

## 5. ĐỐI CHIẾU VỚI DATABASE & CÁC TRƯỜNG HỢP BIÊN ĐÃ KHÓA CHẶT

1. **Không cần sửa bất kỳ bảng hay cột nào trong Database:** Toàn bộ 5 bảng (`shift_templates`, `employee_availabilities`, `shifts`, `shift_swap_requests`, `branch_support_requests`) trong `schema.prisma` đã khớp 100% với mọi luồng S1–S9.
2. **Ca qua đêm vắt sang ngày hôm sau (`22:00` Thứ Sáu ➔ `06:00` sáng Thứ Bảy):**
   - Nhờ `Shift.startTime` và `Shift.endTime` lưu mốc UTC thực tế (`Timestamptz`), phép kiểm tra **Trùng ca (HC2)** và **Nghỉ 8 tiếng (HC3)** hoạt động chính xác tuyệt đối xuyên qua mốc `00:00` nửa đêm! (Ví dụ làm ca đêm kết thúc `06:00` sáng Thứ Bảy thì ca tiếp theo sớm nhất được phép nhận là từ `14:00` chiều Thứ Bảy trở đi — nếu xếp vào Ca Sáng `08:00` Thứ Bảy sẽ bị chặn ngay `ERR_SHIFT_REST_PERIOD`).
3. **Tranh chấp khi 2 Quản lý cùng xếp người vào slot cuối cùng của ca (`maxEmployees`):**
   - Khóa `pg_advisory_xact_lock` trên slot ca đảm bảo người bấm sau phải đợi giao dịch trước xong và nhận đúng lỗi `409 ERR_SHIFT_MAX_CAPACITY`.
4. **Trường `quantity > 1` trong `BranchSupportRequest`:**
   - Bảng `branch_support_requests` có cột `assigned_employee_id` (1 UUID đơn) và `quantity` (số lượng cần mượn). Khi duyệt `fulfill` cho phép truyền mảng `assignedEmployeeIds` (độ dài `<= quantity`) để tạo đủ số ca hỗ trợ tương ứng, đồng thời lưu người đầu tiên vào `assigned_employee_id` để giữ nguyên 100% schema DB hiện có.
