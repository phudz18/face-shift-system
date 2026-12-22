# ĐẶC TẢ PHÂN HỆ 7: NGHỈ PHÉP & QUỸ PHÉP NĂM (LEAVE MANAGEMENT MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/leave/` ⟷ WEB ADMIN & WEB PORTAL NHÂN VIÊN (REACTJS)

> [!IMPORTANT]
> Tài liệu đối chiếu với `BUSINESS_RULES.md` (Mục 1.1, 2.2, 5.1, 5.2), `TECH_RULES.md` (Mục 1, 2, 3, 4), `API_CONTRACT.md` (Mục 2, 3, 6) và `backend/prisma/schema.prisma` (dòng 687–730: `LeaveRequest`, `EmployeeLeaveBalance`, enum `LeaveCategory`, `LeaveStatus`).
> Phân hệ này **đứng sau** Phân hệ 6 (`attendance/`) và **đứng trước** Phân hệ 8 (`payroll/`) trong chuỗi phụ thuộc: `leave` ➔ import `attendance`, `shift`, `employee`, `tenant`. `attendance` **không** import ngược `leave` (chống phụ thuộc vòng — `TECH_RULES.md` Mục 2.2).

> [!WARNING]
> **`API_CONTRACT.md` Mục 6 hiện CHƯA có route nào cho Phân hệ Nghỉ phép.** Toàn bộ route ở Mục 3 dưới đây là đề xuất mới, sẽ được bổ sung vào `API_CONTRACT.md` trước khi code (đúng quy định "mọi thay đổi phải cập nhật hợp đồng trước").

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã | Luồng nghiệp vụ | Endpoint đề xuất | Quyền |
| :--- | :--- | :--- | :--- |
| **L1** | Xem & thiết lập Quỹ phép năm | `GET /api/v1/leave/balances`<br/>`PUT /api/v1/leave/balances/:employeeId/:year` | Xem: bản thân / `owner`, `manager`, `accountant` theo chi nhánh<br/>Thiết lập: `owner`, `manager` |
| **L2** | Nhân viên nộp đơn nghỉ phép | `POST /api/v1/leave/requests` | `staff` (cho chính mình); `owner`, `manager` (nộp hộ) |
| **L3** | Tra cứu danh sách & chi tiết đơn | `GET /api/v1/leave/requests`<br/>`GET /api/v1/leave/requests/:id` | Bản thân / Quản trị theo chi nhánh |
| **L4** | Quản lý duyệt / từ chối đơn | `PATCH /api/v1/leave/requests/:id/review` | `owner`, `manager` (đúng chi nhánh, không tự duyệt đơn của mình) |
| **L5** | Rút đơn đang chờ / Thu hồi đơn đã duyệt | `PATCH /api/v1/leave/requests/:id/cancel` | Đơn `pending`: người sở hữu đơn<br/>Đơn `approved`: `owner`, `manager` (đúng chi nhánh) |
| **L6** | Đóng băng đơn theo kỳ lương (`locked`) | *(Hàm nội bộ — Phân hệ 8 gọi)* | Nội bộ Backend |

---

## 1. KIẾN TRÚC DỮ LIỆU

### 1.1. Sơ đồ thực thể (`schema.prisma` dòng 691–730)

```mermaid
erDiagram
    EMPLOYEE ||--o{ LEAVE_REQUEST : "nộp đơn"
    EMPLOYEE ||--o{ EMPLOYEE_LEAVE_BALANCE : "quỹ phép theo năm"
    BRANCH ||--o{ LEAVE_REQUEST : "chi nhánh xử lý đơn"

    LEAVE_REQUEST {
        uuid id PK
        uuid tenant_id
        uuid branch_id "Chi nhánh gốc của nhân sự lúc nộp"
        uuid employee_id FK
        enum category "annual | sick | maternity | unpaid | other"
        date start_date
        date end_date
        decimal duration_days "Decimal(4,1) — hỗ trợ 0.5 ngày"
        enum status "pending | approved | rejected | cancelled | locked"
        string reason "VarChar(500)"
        uuid approved_by "Người duyệt / từ chối / thu hồi"
        string review_note "VarChar(500) — MỚI: lý do duyệt / từ chối / hủy"
        timestamptz reviewed_at "MỚI: thời điểm xử lý đơn"
        timestamptz created_at
        timestamptz updated_at
    }
    EMPLOYEE_LEAVE_BALANCE {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid employee_id FK "Unique (employee_id, year)"
        int year
        decimal total_accrued "Tổng phép được cấp trong năm"
        decimal used_days "Đã dùng (đơn approved)"
        decimal pending_days "Đang giữ chỗ (đơn pending)"
        decimal remaining_days "Còn lại khả dụng"
    }
```

### 1.2. Bất biến của Quỹ phép (Balance Invariant)

Quỹ phép **chỉ áp dụng cho `category = annual`** (`BUSINESS_RULES.md` Mục 5.1). Các loại `sick`, `maternity`, `unpaid`, `other` không trừ quỹ.

Tại mọi thời điểm, mỗi dòng `employee_leave_balances` phải thỏa:

$$\text{remainingDays} = \text{totalAccrued} - \text{usedDays} - \text{pendingDays} \geq 0$$

| Sự kiện | `pendingDays` | `usedDays` | `remainingDays` |
| :--- | :---: | :---: | :---: |
| Nộp đơn `annual` (L2) | `+ d` | — | `− d` |
| Duyệt đơn (L4 approve) | `− d` | `+ d` | — |
| Từ chối đơn (L4 reject) | `− d` | — | `+ d` |
| Rút đơn đang chờ (L5) | `− d` | — | `+ d` |
| Thu hồi đơn đã duyệt (L5) | — | `− d` | `+ d` |

> [!NOTE]
> Cách "giữ chỗ" bằng `pendingDays` đảm bảo nhân viên còn 2 ngày phép **không thể nộp liền 2 đơn 2 ngày** rồi chờ cả hai được duyệt. Kết quả cuối khi duyệt vẫn đúng quy tắc `BUSINESS_RULES.md` 5.1: `duration_days` được trừ khỏi phần còn lại.

### 1.3. Quy tắc cạnh tranh (Concurrency)
Mọi thao tác ghi làm thay đổi quỹ phép (nộp / duyệt / từ chối / rút / thiết lập quỹ) đều chạy trong `PrismaService.withAdvisoryLock("leave-balance:" + employeeId + ":" + year)`, đọc lại quỹ **bên trong** transaction rồi mới cập nhật — chống trường hợp nhân viên bấm nộp 2 lần cùng mili-giây hoặc Quản lý duyệt trong lúc nhân viên đang rút đơn.

---

## 2. QUY TẮC TÍNH SỐ NGÀY NGHỈ (`durationDays`)

1. **Không vắt qua 2 năm:** `startDate` và `endDate` phải cùng năm dương lịch (vì quỹ phép tính theo `year`). Nghỉ từ 29/12 đến 03/01 ➔ nhân viên tách thành 2 đơn. Lỗi `400 ERR_VALIDATION`.
2. **Độ dài tối đa:** Một đơn tối đa **31 ngày lịch**, riêng `maternity` tối đa **186 ngày lịch** (≈ 6 tháng theo Bộ luật Lao động 2019).
3. **Ngày được tính là ngày nghỉ** (mỗi ngày `D` trong `[startDate, endDate]`, theo `branch.timezone`):
   - **Không tính** nếu `D` là ngày Nghỉ lễ (`Holiday`) của công ty/chi nhánh.
   - **Tính** nếu nhân viên có ca đã công bố (`published` / `confirmed`) trong ngày `D` — đúng thực tế ngành bán lẻ/F&B làm cả cuối tuần.
   - Ngược lại, **không tính** nếu `D` thuộc `branch.weeklyOffDays`; **tính** nếu là ngày thường.
4. **Nghỉ nửa ngày:** Chỉ khi `startDate === endDate`, client gửi `halfDay: true` ➔ `durationDays = 0.5`. Hệ thống **không lưu buổi sáng/chiều** (quyết định D3 — không thêm cột); nhân viên ghi rõ buổi nghỉ trong `reason` nếu cần.
5. Nếu kết quả `durationDays = 0` (toàn ngày lễ/nghỉ tuần) ➔ từ chối `400 ERR_VALIDATION` ("Khoảng ngày đã chọn không có ngày làm việc nào").
6. `durationDays` **luôn do Server tính**, không nhận từ client (Zero-Trust).

---

## 3. CHI TIẾT TỪNG LUỒNG

### LUỒNG L1 — QUỸ PHÉP NĂM

**`GET /api/v1/leave/balances?employeeId=&year=`**
- `staff`: chỉ xem của chính mình (truyền `employeeId` khác ➔ `403 ERR_FORBIDDEN_ROLE`).
- `owner` / `manager` / `accountant`: xem nhân sự thuộc chi nhánh mình quản lý.
- Nếu năm đó chưa có dòng quỹ ➔ trả về quỹ **khởi tạo mặc định** (xem bên dưới) nhưng **không ghi DB** (CQS — hàm đọc không có side-effect).

**`PUT /api/v1/leave/balances/:employeeId/:year`** — `@Roles(owner, manager)`
- Body: `{ totalAccrued: number (0..60, bước 0.5), note?: string }`.
- Ghi đè `totalAccrued`, tính lại `remainingDays = totalAccrued − usedDays − pendingDays`. Nếu kết quả `< 0` ➔ `400 ERR_VALIDATION` (không được cấp thấp hơn số đã dùng + đang chờ).
- `manager` không được tự chỉnh quỹ phép của chính mình.

**Khởi tạo quỹ mặc định (lazy) — ĐÃ CHỐT:** Lần đầu nhân viên nộp đơn `annual` trong năm `Y` mà chưa có dòng quỹ, hệ thống tự tạo:
- `totalAccrued = 12` ngày (mức tối thiểu theo Điều 113 BLLĐ 2019), **tính theo tỷ lệ** nếu `employmentStartDate` thuộc năm `Y`:
  $$\text{totalAccrued} = \text{round}_{0.5}\left(12 \times \frac{\text{số tháng làm việc còn lại trong năm } Y}{12}\right)$$
- Quản lý có thể chỉnh lại bất kỳ lúc nào qua `PUT` ở trên.

---

### LUỒNG L2 — NỘP ĐƠN NGHỈ PHÉP (`POST /api/v1/leave/requests`)

**Request (`CreateLeaveRequestDto` — `dto/create-leave-request.dto.ts`):**
```json
{
  "employeeId": "uuid-tùy-chọn (chỉ owner/manager nộp hộ)",
  "category": "annual",
  "startDate": "2026-12-21",
  "endDate": "2026-12-23",
  "halfDay": false,
  "reason": "Về quê có việc gia đình"
}
```

**Các bước xử lý:**
1. Xác định nhân sự: không truyền `employeeId` ➔ `actor.employeeId`; có truyền và khác bản thân ➔ yêu cầu `owner`/`manager` đúng chi nhánh của nhân sự.
2. `EmployeeService.getActiveEmployeeOrThrow` (phải `active`/`probation`).
3. Kiểm tra ngày:
   - `endDate >= startDate`, cùng năm, không vượt độ dài tối đa (Mục 2).
   - `annual`, `unpaid`, `other`, `maternity`: `startDate >= hôm nay` (theo `branch.timezone`) đối với `staff`.
   - `sick`: cho phép **nộp bù lùi tối đa 7 ngày** (ốm đột xuất, đi làm lại mới nộp).
   - `owner`/`manager` nộp hộ: được phép lùi ngày miễn kỳ công chưa khóa.
4. **Kiểm tra khóa sổ:** Với mọi tháng `YYYY-MM` mà khoảng ngày chạm tới ➔ `AttendanceSummaryService.assertPeriodUnlocked(...)`. Đã khóa ➔ `403 ERR_PERIOD_LOCKED`.
5. **Chống trùng đơn:** Không được tồn tại đơn khác của cùng nhân sự ở trạng thái `pending` / `approved` / `locked` giao với `[startDate, endDate]` ➔ `409 ERR_CONFLICT`.
6. Tính `durationDays` theo Mục 2.
7. Nếu `category = annual` — trong `withAdvisoryLock`:
   - Lấy (hoặc khởi tạo lazy) quỹ năm. Nếu `remainingDays < durationDays` ➔ `400 ERR_VALIDATION` ("Không đủ số ngày phép năm còn lại: còn X, yêu cầu Y").
   - `pendingDays += d`, `remainingDays −= d`.
8. Tạo `LeaveRequest` (`status = pending`, `branchId = employee.branchId`). Bước 7 và 8 nằm chung 1 transaction.
9. Trả `201 Created` kèm đơn và danh sách **ca đang bị trùng** trong khoảng nghỉ (để nhân viên biết cần nhờ người làm thay qua Luồng Đổi ca S7).

---

### LUỒNG L3 — TRA CỨU ĐƠN

**`GET /api/v1/leave/requests`** — Query: `branchId?`, `employeeId?`, `status?`, `category?`, `startDate?`, `endDate?` (lọc theo giao khoảng), `page`, `limit`.
- `staff`: ép `employeeId = actor.employeeId`.
- `owner`/`manager`/`accountant`: theo phạm vi chi nhánh (`resolveAccessibleBranchIds`).

**`GET /api/v1/leave/requests/:id`** — trả chi tiết đơn + thông tin nhân sự + danh sách ca trùng khoảng nghỉ (giúp Quản lý quyết định duyệt).

---

### LUỒNG L4 — DUYỆT / TỪ CHỐI (`PATCH /api/v1/leave/requests/:id/review`)

**Request (`ReviewLeaveDto` — `dto/review-leave.dto.ts`):**
```json
{
  "action": "approve",
  "note": "Đồng ý, đã sắp xếp người thay ca",
  "cancelConflictingShifts": true
}
```

**Quyền:** `@Roles(owner, manager)` thuộc `leave.branchId`. **Cấm tự duyệt đơn của chính mình** (`manager`); `owner` tự nghỉ thì vẫn được tự duyệt (không có cấp trên trong hệ thống).

**Các bước (1 transaction, `withAdvisoryLock` quỹ phép):**
1. Đơn phải đang `pending`, nếu không ➔ `400 ERR_VALIDATION`.
2. Kiểm tra lại khóa sổ cho mọi tháng trong khoảng nghỉ ➔ `403 ERR_PERIOD_LOCKED`.
3. **`action = reject`:** bắt buộc có `note` (lý do từ chối, tối thiểu 5 ký tự). `status = rejected`, `approvedBy = actor.userId`, `reviewNote = note`, `reviewedAt = nowUtc()`; nếu `annual` hoàn `pendingDays` về `remainingDays`.
4. **`action = approve`:**
   - Nhân sự vẫn phải `active`/`probation`.
   - Nếu `annual`: `pendingDays −= d`, `usedDays += d`.
   - **Xử lý ca bị trùng:** Tìm các ca `published`/`confirmed` của nhân sự trong khoảng nghỉ:
     - `cancelConflictingShifts = true` ➔ hủy các ca đó (`status = cancelled`, đồng thời hủy các yêu cầu đổi ca đang chờ — tái sử dụng logic của `ShiftService`).
     - `cancelConflictingShifts = false` (mặc định) và có ca trùng ➔ `409 ERR_CONFLICT` kèm danh sách ca, buộc Quản lý chủ động quyết định (tránh trường hợp duyệt phép xong ca vẫn treo, ngày đó bị tính `absent`).
   - `status = approved`, `approvedBy = actor.userId`, `reviewNote = note ?? null`, `reviewedAt = nowUtc()`.
5. **Sau commit:** gọi `AttendanceSummaryService.syncApprovedLeaveSummaries(...)` với các ngày **được tính** (Mục 2.3) ➔ bảng công các ngày đó chuyển `status = leave` (đã có sẵn trong Phân hệ 6, chỉ ghi đè dòng chưa có Check-in).

---

### LUỒNG L5 — RÚT ĐƠN / THU HỒI ĐƠN ĐÃ DUYỆT (`PATCH /api/v1/leave/requests/:id/cancel`)

**Request:** `{ "note": "Lý do hủy (tùy chọn với đơn pending, bắt buộc với đơn approved)" }`

**Trường hợp 1 — Rút đơn đang chờ (`status = pending`):**
- Chỉ nhân sự sở hữu đơn được rút.
- `status = cancelled`, `reviewNote = note ?? null`, `reviewedAt = nowUtc()`.
- Nếu `annual`: hoàn `pendingDays` về `remainingDays`.

**Trường hợp 2 — Thu hồi đơn đã duyệt (`status = approved`, quyết định D4):**
- Chỉ `owner` / `manager` thuộc `leave.branchId` (manager không tự thu hồi đơn của chính mình). Nhân viên đổi ý thì báo Quản lý thao tác.
- Điều kiện: `startDate > hôm nay` (theo `branch.timezone` — chưa bắt đầu nghỉ) **và** mọi tháng trong khoảng nghỉ chưa khóa sổ.
- Bắt buộc có `note`.
- `status = cancelled`, `approvedBy = actor.userId`, `reviewNote = note`, `reviewedAt = nowUtc()`.
- Nếu `annual`: `usedDays −= d`, `remainingDays += d`.
- **Sau commit:** gọi `AttendanceSummaryService.revertLeaveSummaries(...)` để tính lại bảng công các ngày đó (bỏ trạng thái `leave`).
- Các ca đã bị hủy khi duyệt **không tự khôi phục** — Quản lý xếp lại ca nếu cần (tránh khôi phục nhầm ca đã có người khác nhận thay).

**Đơn `rejected`, `cancelled`, `locked`:** không thể hủy ➔ `400 ERR_VALIDATION`.

---

### LUỒNG L6 — ĐÓNG BĂNG THEO KỲ LƯƠNG (`status = locked`)

`LeaveService` export hàm nội bộ cho Phân hệ 8:

| Hàm | Mục đích |
| :--- | :--- |
| `lockLeavesForPeriod(tenantId, branchId, period, tx?)` | Khi bảng lương kỳ `YYYY-MM` chốt `locked`: chuyển mọi đơn `approved` có khoảng ngày giao kỳ đó sang `locked` — không thể sửa/hủy nữa (`BUSINESS_RULES.md` 5.2) |
| `getApprovedLeaveDaysForPayroll(tenantId, branchId, period)` | Trả tổng ngày nghỉ theo `category` của từng nhân sự trong kỳ (phép năm có lương, ốm, không lương…) để tính lương |

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 5 FILE (`backend/src/modules/leave/`)

| File | Trách nhiệm |
| :--- | :--- |
| [`dto/create-leave-request.dto.ts`](file:///D:/face-shift-system/backend/src/modules/leave/dto/create-leave-request.dto.ts) | `CreateLeaveRequestDto` (L2), `FilterLeaveRequestDto` (L3), `FilterLeaveBalanceDto` & `UpsertLeaveBalanceDto` (L1) |
| [`dto/review-leave.dto.ts`](file:///D:/face-shift-system/backend/src/modules/leave/dto/review-leave.dto.ts) | `ReviewLeaveDto` (L4) |
| [`leave.controller.ts`](file:///D:/face-shift-system/backend/src/modules/leave/leave.controller.ts) | Toàn bộ route `/api/v1/leave/...` (L1–L5) |
| [`leave.service.ts`](file:///D:/face-shift-system/backend/src/modules/leave/leave.service.ts) | Logic L1–L6, tính `durationDays`, bất biến quỹ phép, gọi `AttendanceSummaryService`, `ShiftService`, `EmployeeService`, `TenantService` |
| [`leave.module.ts`](file:///D:/face-shift-system/backend/src/modules/leave/leave.module.ts) | Import `TenantModule`, `EmployeeModule`, `ShiftModule`, `AttendanceModule`; **export `LeaveService`** |

**Hàm nội bộ cần bổ sung ở module khác (giữ ranh giới, không gọi chéo Prisma):**
- `ShiftService.listActiveShiftsForEmployeeInRange(...)` và `ShiftService.cancelShiftsForApprovedLeave(..., tx)`.
- `TenantService.listHolidaysInRange(...)` (thay vì gọi `findHolidayOnDate` lặp từng ngày).
- `AttendanceSummaryService.revertLeaveSummaries(...)` — tính lại các dòng công đang ở trạng thái `leave` khi đơn bị thu hồi (L5).

---

## 5. TRƯỜNG HỢP BIÊN & CÁCH XỬ LÝ

| # | Tình huống | Xử lý |
| :---: | :--- | :--- |
| 1 | Còn 2 ngày phép, nộp liền 2 đơn 2 ngày | Đơn thứ 2 bị chặn vì đơn 1 đã giữ chỗ `pendingDays` |
| 2 | Bấm "Gửi đơn" 2 lần cùng lúc | `withAdvisoryLock` + kiểm tra trùng khoảng ngày ➔ lần 2 nhận `409` |
| 3 | Nghỉ phép rơi vào Chủ nhật nhưng hôm đó có ca làm | Tính là ngày nghỉ (Mục 2.3) — đúng thực tế F&B |
| 4 | Nghỉ phép trùng ngày lễ có lương | Ngày lễ không trừ phép |
| 5 | Được duyệt phép nhưng vẫn ra Kiosk quẹt mặt đi làm | Phân hệ 6 vẫn ghi sự kiện; dòng công có Check-in sẽ là `present`/`late`, `syncApprovedLeaveSummaries` không ghi đè dòng đã có Check-in. Quản lý tự đối soát |
| 6 | Kỳ công tháng đã khóa sổ, nhân viên nộp bù đơn ốm | `403 ERR_PERIOD_LOCKED` |
| 7 | Nhân viên bị chuyển chi nhánh khi đơn đang chờ | Đơn giữ `branchId` lúc nộp; Quản lý chi nhánh cũ duyệt (hoặc `owner`) |
| 8 | Nhân viên nghỉ việc khi còn đơn `pending` | Duyệt bị chặn `400 ERR_EMPLOYEE_NOT_ACTIVE`; Quản lý chỉ có thể từ chối để hoàn quỹ |
| 9 | Quản lý chi nhánh A cố duyệt đơn nhân viên chi nhánh B | `403 ERR_FORBIDDEN_ROLE` |
| 10 | Manager tự nộp rồi tự duyệt đơn của mình | `403 ERR_FORBIDDEN_ROLE` — phải do `owner` duyệt |

---

## 6. ĐỐI CHIẾU DATABASE & CÁC ĐIỂM CẦN QUYẾT ĐỊNH

### 6.1. Đã khớp hoàn toàn
- `leave_requests`, `employee_leave_balances`, enum `leave_category`, `leave_status`, `@@unique([employeeId, year])`, `Decimal(4,1)` hỗ trợ nửa ngày.

### 6.2. Các quyết định đã chốt (09/12/2026)

| # | Vấn đề | Quyết định |
| :---: | :--- | :--- |
| **D1** | Enum `leave_status` chưa có trạng thái hủy | **Thêm** giá trị `cancelled` |
| **D2** | Chưa lưu lý do duyệt/từ chối và thời điểm xử lý | **Thêm** cột `review_note VARCHAR(500) NULL`, `reviewed_at TIMESTAMPTZ(6) NULL` |
| **D3** | Chưa lưu buổi sáng/chiều khi nghỉ nửa ngày | **Không thêm cột** — chỉ lưu `durationDays = 0.5`, buổi nghỉ ghi trong `reason` |
| **D4** | Chưa có đường thu hồi đơn đã duyệt | **Có** — Quản lý thu hồi qua `PATCH /:id/cancel` (Luồng L5, trường hợp 2) |
| **D5** | Quỹ phép mặc định | **12 ngày/năm**, chia tỷ lệ theo tháng nếu vào làm giữa năm; Quản lý chỉnh được qua `PUT /leave/balances/...` |
| **D6** | Sự kiện `manager_adjust` (Phân hệ 6) đang mượn `method = pin_fallback` | **Thêm** giá trị `manual` vào enum `attendance_method`, cập nhật `AttendanceSummaryService.adjustAttendance` dùng `manual` |

### 6.3. Migration sẽ tạo trước khi code

Tên dự kiến: `prisma/migrations/<timestamp>_leave_review_cancel_and_manual_method/migration.sql` — **chỉ thêm, không xóa/sửa dữ liệu cũ**:

```sql
ALTER TYPE "leave_status" ADD VALUE IF NOT EXISTS 'cancelled';
ALTER TYPE "attendance_method" ADD VALUE IF NOT EXISTS 'manual';

ALTER TABLE "leave_requests"
  ADD COLUMN "review_note" VARCHAR(500),
  ADD COLUMN "reviewed_at" TIMESTAMPTZ(6);
```

Đồng thời cập nhật `schema.prisma` tương ứng (`LeaveStatus.cancelled`, `AttendanceMethod.manual`, `LeaveRequest.reviewNote`, `LeaveRequest.reviewedAt`).
