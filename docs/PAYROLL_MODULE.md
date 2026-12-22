# ĐẶC TẢ PHÂN HỆ 8: TÍNH LƯƠNG, PHIẾU LƯƠNG & KHÓA SỔ TÀI CHÍNH (PAYROLL MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/payroll/` ⟷ WEB ADMIN & WEB PORTAL NHÂN VIÊN (REACTJS)

> [!IMPORTANT]
> Phân hệ này là **đích đến tài chính cuối tháng** của toàn hệ thống, tổng hợp dữ liệu đầu ra đã chuẩn hóa từ **Phân hệ 2 (`tenant/` — Ngày lễ & Tiền tệ chi nhánh)**, **Phân hệ 3 (`employee/` — Lịch sử hợp đồng & Mức lương `PayBasis`)**, **Phân hệ 6 (`attendance/` — Bảng tổng hợp giờ công, Tăng ca, Đi trễ & Khóa kỳ công)** và **Phân hệ 7 (`leave/` — Ngày nghỉ phép hưởng lương / không lương)**.
> Tài liệu đối chiếu nghiêm ngặt với `BUSINESS_RULES.md` (Mục 5.2), `TECH_RULES.md` (Mục 1, 2, 3, 4), `EMPLOYEE_MODULE.md` (Mục 2.1, Luồng E6) và `backend/prisma/schema.prisma` (dòng 31–38, 115–134, 733–791).

> [!NOTE]
> **Trạng thái hợp đồng API:** Danh mục 10 endpoint của Phân hệ Lương dưới đây đã được đồng bộ chính thức vào `API_CONTRACT.md` Mục 6.

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã | Luồng nghiệp vụ | Endpoint đề xuất | Quyền truy cập (Khớp bảo mật lương ở `EMPLOYEE_MODULE.md` 2.1) |
| :--- | :--- | :--- | :--- |
| **P1** | Quản lý Chính sách Tham số Tính lương (`PayrollPolicy`) | `GET /api/v1/payroll/policies`<br/>`POST /api/v1/payroll/policies` | Xem: `owner`, `accountant`<br/>Thiết lập mới: chỉ `owner` |
| **P2** | Chạy Tính / Tính lại Bảng lương nháp theo Kỳ (`YYYY-MM`) | `POST /api/v1/payroll/generate` | `owner`, `accountant` (đúng chi nhánh) |
| **P3** | Tra cứu Bảng lương Chi nhánh & Xem Phiếu lương Cá nhân | `GET /api/v1/payroll/records`<br/>`GET /api/v1/payroll/records/:recordId` | `owner`, `accountant` (theo chi nhánh)<br/>`staff` / `manager`: **chỉ xem phiếu lương của chính mình** (khi đã `reviewed` / `locked`) |
| **P4** | Thêm / Xóa Khoản mục Lương Thủ công (Thưởng, Phụ cấp, Tip, Hoa hồng, Phạt) | `POST /api/v1/payroll/records/:recordId/line-items`<br/>`DELETE /api/v1/payroll/records/:recordId/line-items/:itemId` | `owner`, `accountant` (đúng chi nhánh, chỉ khi phiếu lương đang `draft`) |
| **P5** | Luồng Phê duyệt & Khóa cứng Bảng lương Kỳ (`draft` ➔ `pending_review` ➔ `reviewed` ➔ `locked`) | `PATCH /api/v1/payroll/submit-review`<br/>`PATCH /api/v1/payroll/review`<br/>`PATCH /api/v1/payroll/lock` | Trình duyệt: `owner`, `accountant`<br/>Duyệt & Khóa cứng cuối cùng: **chỉ `owner`** |
| **P6** | Hook Liên phân hệ Chống mở khóa kỳ công & Chống sửa lương lùi vào kỳ đã khóa | *(Hàm nội bộ đăng ký lúc `OnModuleInit` + BullMQ Worker `payroll`)* | Nội bộ Backend |

> [!NOTE]
> **Bảo mật tuyệt đối dữ liệu thu nhập (`EMPLOYEE_MODULE.md` Mục 2.1):**
> Vai trò Quản lý cửa hàng (`manager`) chỉ phụ trách vận hành ca, chấm công và duyệt nghỉ phép — **`manager` KHÔNG được cấp quyền xem bảng lương của nhân viên khác trong chi nhánh**, chỉ xem được phiếu lương cá nhân của chính mình giống như `staff`. Chỉ `owner` và `accountant` (đúng chi nhánh) mới được thao tác nghiệp vụ lương.

---

## 1. KIẾN TRÚC DỮ LIỆU & MÔ HÌNH TÀI CHÍNH

### 1.1. Sơ đồ 3 Thực thể Phân hệ Lương (`schema.prisma` dòng 736–791)

```mermaid
erDiagram
    TENANT ||--o{ PAYROLL_POLICY : "cấu hình hệ số OT, BHXH, thuế, phạt"
    BRANCH ||--o{ PAYROLL_RECORD : "bảng lương chi nhánh theo kỳ YYYY-MM"
    EMPLOYEE ||--o{ PAYROLL_RECORD : "Unique (employee_id, period, branch_id)"
    EMPLOYEE ||--o{ EMPLOYEE_COMPENSATION_HISTORY : "pay_basis & rate theo giai đoạn"
    PAYROLL_RECORD ||--o{ PAYROLL_LINE_ITEM : "chi tiết từng dòng thu nhập / khấu trừ"

    PAYROLL_POLICY {
        uuid id PK
        uuid tenant_id
        string type "Mã tham số chính sách (VarChar 100)"
        decimal rate "Decimal(15,4) — Tỷ lệ / Hệ số / Đơn giá"
        date effective_from "Ngày bắt đầu hiệu lực"
        date effective_to "nullable = đang áp dụng"
        timestamptz created_at
    }
    PAYROLL_RECORD {
        uuid id PK
        uuid tenant_id
        uuid branch_id FK
        uuid employee_id FK
        string period "Định dạng YYYY-MM"
        enum status "draft | pending_review | reviewed | locked"
        decimal gross_amount "Tổng thu nhập gộp Decimal(15,2)"
        decimal social_insurance_amount "Trích BHXH/BHYT/BHTN"
        decimal tax_amount "Thuế TNCN khấu trừ"
        decimal total_deductions "Tổng khấu trừ (BH + Thuế + Phạt)"
        decimal net_amount "Thực lĩnh = max(0, gross - deductions)"
        string currency "Lấy từ branch.currency (VND)"
        uuid created_by
        uuid reviewed_by
        uuid locked_by
    }
    PAYROLL_LINE_ITEM {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid payroll_record_id FK
        enum item_type "base_salary | overtime_pay | allowance | bonus | tip | commission | late_penalty"
        decimal amount "Decimal(15,2) (Số tiền dương của khoản mục)"
        string note "Diễn giải công thức tính / ghi chú kế toán"
    }
```

### 1.2. Từ điển 7 Tham số Chính sách Động (`PayrollPolicy.type`)

Bảng `payroll_policies` hoạt động theo cơ chế **Append-Only theo ngày hiệu lực** (`effectiveFrom` ➔ `effectiveTo`, giống lịch sử lương `EmployeeCompensationHistory`). Nếu công ty chưa cấu hình bản ghi nào, hệ thống dùng **giá trị mặc định chuẩn Bộ luật Lao động Việt Nam** để chạy ngay không cần cài đặt phức tạp:

| Mã `type` chuẩn | Ý nghĩa nghiệp vụ | Giá trị mặc định | Đơn vị |
| :--- | :--- | :---: | :--- |
| `standard_daily_hours` | Số giờ làm việc chuẩn/ngày để quy đổi ra đơn giá giờ | **`8.0000`** | Giờ / ngày |
| `standard_monthly_days` | Định mức ngày công chuẩn/tháng để quy đổi đơn giá giờ OT cho lương `monthly` | **`26.0000`** | Ngày / tháng |
| `overtime_multiplier` | Hệ số nhân tiền làm thêm giờ ngày thường | **`1.5000`** (150%) | Hệ số nhân |
| `late_penalty_per_minute` | Mức khấu trừ trên mỗi phút đi trễ / về sớm vượt ân hạn | **`0.0000`** *(không phạt nếu không bật)* | Tiền tệ / phút |
| `social_insurance_rate` | Tỷ lệ trích BHXH + BHYT + BHTN phần NLĐ (chỉ áp dụng `contractType = full_time`) | **`0.0000`** *(khi bật thường là `0.1050` = 10.5%)* | Tỷ lệ (`0..1`) |
| `personal_deduction_amount` | Mức giảm trừ gia cảnh bản thân trước khi tính thuế TNCN (`full_time`) | **`11000000.0000`** | Tiền tệ / tháng |
| `flat_tax_rate` | Tỷ lệ thuế TNCN khấu trừ trên phần thu nhập tính thuế dương | **`0.0000`** *(khi bật ví dụ `0.1000` = 10%)* | Tỷ lệ (`0..1`) |

---

## 2. CÔNG THỨC ĐỘNG CƠ TÍNH LƯƠNG ĐA HÌNH THỨC (`PayBasis`)

### 2.1. Tập Nhân sự & Hạch toán Liên Chi nhánh (Hỗ trợ Tạm thời vs Điều chuyển Chính thức)

Để giải quyết triệt để cả **ca hỗ trợ tạm thời liên chi nhánh** lẫn **điều chuyển chính thức giữa tháng hoặc đầu tháng sau trước ngày chốt lương**, hệ thống **không lọc mù theo cột `Employee.branchId` hiện tại** mà xác định theo **Biên chế Hợp đồng Lương trong Kỳ (`EmployeeCompensationHistory.branchId`)**:

1. **Đối tượng thuộc Bảng lương Chi nhánh `B` trong kỳ `[đầu kỳ, cuối kỳ]`:**
   - Nhân sự có `deletedAt = null`, `employmentStartDate <= cuối kỳ`, (`terminationDate IS NULL` hoặc `terminationDate >= đầu kỳ`), **VÀ** có ít nhất 1 bản ghi `EmployeeCompensationHistory` mang **`comp.branchId = B`** giao với `[đầu kỳ, cuối kỳ]` *(kèm quét thêm nhân sự hiện đang thuộc `Employee.branchId = B` nhưng chưa kịp nhập hợp đồng lương để phát cảnh báo `warnings` cho Kế toán)*.
2. **Trường hợp 1 — Đi làm Hỗ trợ TẠM THỜI sang chi nhánh khác (`BranchSupportRequest` ở Phân hệ 5):**
   - Nhân sự vẫn mang hợp đồng `comp.branchId = A`, ca đi hỗ trợ ở Chi nhánh B có `Shift.branchId = B` nhưng **`Shift.homeBranchId = A`**.
   - Động cơ tính lương tại Chi nhánh `A` gom toàn bộ dòng công có **`shift.homeBranchId = A`** (cả ca làm tại `A` lẫn ca đi hỗ trợ tạm thời tại `B`) + dòng công không ca / phép tại `A` về **1 phiếu lương duy nhất tại Chi nhánh gốc `A`**. Chi nhánh `B` chạy lương sẽ không tính trùng nhân sự sang hỗ trợ.
3. **Trường hợp 2 — Điều chuyển CHÍNH THỨC sang chi nhánh khác (`PATCH /employees/:id/transfer` ở Phân hệ 3):**
   - **Chuyển đầu tháng sau trước ngày chốt lương tháng cũ** (ví dụ làm hết tháng `12` ở Hà Nội, ngày `02/01` chuyển vào TP.HCM, ngày `05/01` Kế toán Hà Nội mới chạy lương `2026-12`): Nhờ bản ghi `EmployeeCompensationHistory` trong tháng `12` vẫn lưu `comp.branchId = HQ_HN`, ngày `05/01` Hà Nội chạy lương vẫn lên đủ 100% lương tháng `12` cho nhân sự đó, không bao giờ bị rơi sót!
   - **Chuyển ngay giữa tháng** (ví dụ ngày `16/12` chuyển từ Hà Nội vào TP.HCM): Phân hệ 3 đã tự động cắt `EmployeeCompensationHistory` thành 2 đoạn (`01..15/12` thuộc `HQ_HN`, `16..31/12` thuộc `CN_HCM`) và `PayrollRecord` có khóa `@@unique([employeeId, period, branchId])`. Nhờ đó:
     - Kế toán Hà Nội lập phiếu lương giai đoạn `01..15/12` (chỉ gom các dòng công có `shift.homeBranchId = HQ_HN` / `branchId = HQ_HN` nằm trong đoạn `01..15/12`).
     - Kế toán TP.HCM lập phiếu lương giai đoạn `16..31/12` (chỉ gom các dòng công thuộc `CN_HCM` nằm trong đoạn `16..31/12`).
     - Mức giảm trừ gia cảnh bản thân (`personal_deduction_amount`) cũng được phân bổ theo tỷ lệ số ngày hợp đồng tại từng chi nhánh trong tháng để không bao giờ bị tính giảm trừ gia cảnh trùng 2 lần!
4. **Trường hợp 3 — Nhân sự nghỉ việc giữa tháng (`terminated` ngày `20/12`):**
   - Nhờ điều kiện `terminationDate >= đầu kỳ`, nhân sự đã nghỉ việc vẫn được tính đủ lương cho các ngày làm việc từ `01/12` đến `terminationDate`.

### 2.2. Xử lý Tăng lương / Đổi hợp đồng Giữa tháng (Time-Sliced Compensation)
Thay vì chỉ lấy mức lương vào ngày cuối tháng, hệ thống tải toàn bộ các bản ghi `EmployeeCompensationHistory` giao với `[ngày đầu kỳ, ngày cuối kỳ]`:
- Mỗi ngày `D` trong kỳ được ánh xạ vào đúng bản ghi lương có `effectiveFrom <= D <= (effectiveTo ?? ∞)`.
- Nhờ vậy, nếu nhân viên hết thử việc ngày `15/12` (lương 8 triệu) và lên chính thức từ `16/12` (lương 10 triệu), nửa đầu tháng được tính đúng theo mức 8 triệu và nửa cuối tháng tính đúng theo mức 10 triệu, kèm dòng diễn giải chi tiết trong `PayrollLineItem.note`!

### 2.3. Công thức Lương Cơ bản (`base_salary`) & Làm thêm giờ (`overtime_pay`) theo 4 loại `PayBasis`

Với mỗi giai đoạn hợp đồng có mức `rate` hiệu lực trong kỳ:

1. **Hình thức `hourly` (`rate` = Đơn giá / 1 giờ — Phổ biến cho Part-time / Sinh viên F&B):**
   - $\text{baseSalary} = \sum (\text{actualWorkHours}_{\text{ngày}} \times \text{rate})$
   - $\text{overtimePay} = \sum (\text{overtimeHours}_{\text{ngày}} \times \text{rate} \times \text{overtimeMultiplier}) + \text{Phần cộng thêm hệ số Ngày Lễ}$
2. **Hình thức `shift` (`rate` = Đơn giá / 1 ca hoàn thành):**
   - Mỗi dòng công gắn ca có đi làm thực tế (`actualWorkHours > 0`) được tính `1 ca`:
     $$\text{baseSalary} = \text{Số ca hoàn thành} \times \text{rate}$$
   - Đơn giá giờ quy đổi để tính OT: $\text{hourlyEq} = \frac{\text{rate}}{\text{standardDailyHours}}$, $\text{overtimePay} = \text{overtimeHours} \times \text{hourlyEq} \times \text{overtimeMultiplier}$.
3. **Hình thức `daily` (`rate` = Đơn giá / 1 ngày công):**
   - Mỗi ngày có đi làm thực tế (`actualWorkHours > 0`; tính `0.5` ngày nếu ngày đó có đơn nghỉ phép không lương nửa ngày, ngược lại `1.0` ngày) + số ngày nghỉ phép năm hưởng lương (`annual`) + số ngày nghỉ Lễ hưởng lương (`Holiday.isPaid` đối với `full_time`):
     $$\text{baseSalary} = \text{payableDays} \times \text{rate}$$
   - Đơn giá giờ quy đổi OT: $\text{hourlyEq} = \frac{\text{rate}}{\text{standardDailyHours}}$.
4. **Hình thức `monthly` (`rate` = Lương cố định tháng — Phổ biến cho Văn phòng & Full-time):**
   - Gọi $W$ là **tổng số ngày làm việc theo lịch chuẩn của chi nhánh trong tháng đó** (tất cả các ngày trong tháng không nằm trong `branch.weeklyOffDays` — ví dụ tháng 2 có 20 ngày, tháng 12 có 23 ngày, bao gồm cả ngày Lễ rơi vào ngày trong tuần).
   - Số ngày hưởng lương thực tế $\text{payableDays}$ = (Số ngày có đi làm) + (Số ngày nghỉ phép năm `annual` đã duyệt) + (Số ngày Lễ có lương `Holiday.isPaid` nằm trong thời hạn làm việc).
   - **Công thức chuẩn (đi làm đủ lịch tháng nhận đúng 100% `rate`, nghỉ không lương trừ đúng tỷ lệ):**
     $$\text{baseSalary} = \text{rate} \times \frac{\text{payableDays}}{W}$$
   - Đơn giá giờ quy đổi để tính OT: $\text{hourlyEq} = \frac{\text{rate}}{\text{standardMonthlyDays} \times \text{standardDailyHours}}$.

**Quy tắc Hệ số Đi làm Ngày Lễ (`Holiday.multiplierRate`):**
- Nếu nhân viên **đi làm thực tế** vào ngày có bản ghi `Holiday` với `multiplierRate > 1.0` (ví dụ `2.0` hoặc `3.0`): phần lương giờ/ngày cơ bản (`1.0x`) đã nằm trong `base_salary`, phần chênh lệch nhân thêm `(multiplierRate - 1.0)x` được cộng tự động vào khoản mục `overtime_pay` kèm ghi chú rõ tên ngày Lễ!

**Quy tắc Nghỉ phép theo Luật Lao động & Luật BHXH:**
- Nghỉ phép năm (`LeaveCategory.annual`): **Doanh nghiệp trả 100% lương** (tính vào `payableDays`).
- Nghỉ không lương (`unpaid`), Nghỉ ốm (`sick`), Thai sản (`maternity`): **Không cộng vào lương cơ bản do doanh nghiệp chi trả** (vì `sick` và `maternity` do cơ quan Bảo hiểm Xã hội chi trả trợ cấp riêng theo hồ sơ BHXH). Nếu doanh nghiệp muốn hỗ trợ thêm cho `other` / `sick`, Kế toán thêm khoản mục `allowance` thủ công ở Luồng P4.

### 2.4. Bất biến Tổng hợp Tài chính trên `PayrollRecord`

Mọi lần tính lương hoặc thêm/xóa `PayrollLineItem` đều tính lại 5 con số tổng hợp theo công thức bất biến:

1. **Tổng thu nhập gộp (`grossAmount`):**
   $$\text{grossAmount} = \sum_{\text{type} \neq \text{late\_penalty}} \text{lineItem.amount}$$
   *(Gồm `base_salary` + `overtime_pay` + `allowance` + `bonus` + `tip` + `commission`).*
2. **Phạt đi trễ / về sớm (`latePenaltyTotal`):**
   - Khoản tự động (chỉ tạo khi `late_penalty_per_minute > 0` và tổng phút trễ + về sớm `> 0`): $(\text{totalLateMinutes} + \text{totalEarlyLeaveMinutes}) \times \text{latePenaltyPerMinute}$.
   - Cộng các dòng `late_penalty` thủ công (nếu có).
3. **Bảo hiểm bắt buộc (`socialInsuranceAmount`):**
   - Nếu hợp đồng hiện hành là `full_time` và `social_insurance_rate > 0`:
     $$\text{socialInsuranceAmount} = \text{round}(\text{baseSalary} \times \text{socialInsuranceRate},\ 2)$$
   - Ngược lại (`part_time`, `intern` hoặc tỷ lệ = `0`): `0.00`.
4. **Thuế TNCN (`taxAmount`):**
   - Với `full_time`: $\text{taxableIncome} = \max(0,\ \text{grossAmount} - \text{socialInsuranceAmount} - \text{personalDeductionAmount})$ ➔ $\text{taxAmount} = \text{round}(\text{taxableIncome} \times \text{flatTaxRate},\ 2)$.
   - Với `part_time` / `intern`: nếu `flat_tax_rate > 0` và `grossAmount >= 2,000,000` (ngưỡng khấu trừ vãng lai) ➔ $\text{round}(\text{grossAmount} \times \text{flatTaxRate},\ 2)$, ngược lại `0.00`.
5. **Tổng khấu trừ & Thực lĩnh (`totalDeductions` & `netAmount`):**
   $$\text{totalDeductions} = \text{socialInsuranceAmount} + \text{taxAmount} + \text{latePenaltyTotal}$$
   $$\text{netAmount} = \max(0,\ \text{grossAmount} - \text{totalDeductions})$$

---

## 3. CHI TIẾT TỪNG LUỒNG NGHIỆP VỤ

### LUỒNG P1 — QUẢN LÝ CHÍNH SÁCH THAM SỐ LƯƠNG (`PayrollPolicy`)

1. **`GET /api/v1/payroll/policies`** — `@Roles(owner, accountant)`:
   - Trả danh sách lịch sử chính sách của Tenant + bảng `effectiveDefaults` (giá trị hiệu lực hiện tại của đủ 7 tham số chuẩn, ghép giữa DB và giá trị mặc định).
2. **`POST /api/v1/payroll/policies`** — `@Roles(owner)`:
   - Body: `{ type, rate, effectiveFrom }`.
   - Kiểm tra `type` thuộc 7 mã tham số chuẩn; `effectiveFrom` không rơi vào kỳ đã có bảng lương `locked`.
   - Tự động đóng bản ghi chính sách cũ cùng `type` đang mở (`effectiveTo = effectiveFrom - 1 ngày`) và tạo bản ghi mới trong 1 Transaction (Append-Only).

---

### LUỒNG P2 — CHẠY TÍNH / TÍNH LẠI BẢNG LƯƠNG NHÁP (`POST /api/v1/payroll/generate`)

**Request (`GeneratePayrollDto` — `dto/generate-payroll.dto.ts`):**
```json
{
  "branchId": "branch-uuid",
  "period": "2026-12",
  "resetManualItems": false,
  "async": false
}
```

**Các bước xử lý (trong `PrismaService.withAdvisoryLock("payroll:" + branchId + ":" + period)`):**
1. Kiểm tra quyền `@Roles(owner, accountant)` trên `branchId`; không cho phép chạy kỳ lương của tháng tương lai (`period > tháng hiện tại` theo `branch.timezone`).
2. Nếu kỳ `(branchId, period)` đã có `PayrollRecord` ở trạng thái **`locked`** ➔ chặn ngay **`403 ERR_PERIOD_LOCKED`**.
3. Nếu `async === true`: đẩy job `JOB_NAMES.CALCULATE_MONTHLY_PAYROLL` vào hàng đợi BullMQ `QUEUE_NAMES.PAYROLL` và trả `202 Accepted` kèm `jobId`. Mặc định `async === false` tính đồng bộ và trả kết quả ngay.
4. Thu thập dữ liệu qua hàm export của các phân hệ (tuân thủ `TECH_RULES.md` 2.1 — không đọc chéo bảng Prisma):
   - Danh sách nhân sự đủ điều kiện + lịch sử lương trong kỳ từ `EmployeeService`.
   - Tổng hợp giờ công, tăng ca, phút trễ/sớm từ `AttendanceSummaryService.getPeriodSummariesForPayroll(...)`.
   - Tổng hợp ngày nghỉ phép đã duyệt từ `LeaveService.getApprovedLeaveDaysForPayroll(...)`.
   - Danh sách ngày lễ trong kỳ từ `TenantService.listHolidaysInRange(...)`.
5. Với từng nhân sự:
   - Nếu phiếu lương chưa có ➔ tạo mới `status = draft`.
   - Nếu phiếu lương đang ở `draft` / `pending_review` / `reviewed`: chuyển về `draft`, xóa các `PayrollLineItem` tự động (`base_salary`, `overtime_pay`, và `late_penalty` tự động mang nhãn `[AUTO]`), **giữ nguyên các khoản mục Kế toán đã nhập tay (`[MANUAL]`)** trừ khi `resetManualItems === true`!
   - Tính lại toàn bộ `grossAmount`, `socialInsuranceAmount`, `taxAmount`, `totalDeductions`, `netAmount`.
6. Trả về kết quả tổng hợp lô tính lương kèm mảng **`warnings`** (ví dụ: nhân sự chưa có hợp đồng lương, nhân sự còn dòng công quên Check-out chưa xử lý, nhân sự còn đơn nghỉ phép `pending` chưa duyệt).

---

### LUỒNG P3 — TRA CỨU BẢNG LƯƠNG & PHIẾU LƯƠNG CÁ NHÂN

1. **`GET /api/v1/payroll/records`** (`branchId?`, `period?`, `employeeId?`, `status?`, `page`, `limit`):
   - **`owner` / `accountant`:** Xem toàn bộ trạng thái (`draft`, `pending_review`, `reviewed`, `locked`) trong phạm vi chi nhánh được phân quyền.
   - **`staff` (và `manager` khi xem lương):** Hệ thống **ép cứng `employeeId = actor.employeeId`** và **chỉ trả các phiếu lương đã được duyệt (`status IN ('reviewed', 'locked')`)** — nhân viên không nhìn thấy bảng nháp khi Kế toán đang tính dở; cố truyền `employeeId` của người khác ➔ **`403 ERR_FORBIDDEN_ROLE`**.
2. **`GET /api/v1/payroll/records/:recordId`**:
   - Trả chi tiết 1 phiếu lương kèm toàn bộ mảng `lineItems` (từng dòng lương chính, OT, thưởng, tip, phạt) theo đúng quy tắc phân quyền trên.

---

### LUỒNG P4 — THÊM / XÓA KHOẢN MỤC LƯƠNG THỦ CÔNG (`dto/add-line-item.dto.ts`)

1. **`POST /api/v1/payroll/records/:recordId/line-items`** — `@Roles(owner, accountant)`:
   - Body (`AddPayrollLineItemDto`): `{ itemType: 'allowance' | 'bonus' | 'tip' | 'commission' | 'late_penalty', amount: number (> 0), note: string }`.
   - Chỉ cho phép thao tác khi `record.status === 'draft'` (nếu `locked` ➔ `403 ERR_PERIOD_LOCKED`; nếu đang `pending_review`/`reviewed` ➔ `400 ERR_VALIDATION` yêu cầu trả về nháp trước).
   - Chèn `PayrollLineItem` (đánh dấu `[MANUAL]` ở ghi chú nội bộ) và tự động cộng/trừ tính lại `grossAmount`, `taxAmount`, `totalDeductions`, `netAmount` trong cùng 1 Transaction.
2. **`DELETE /api/v1/payroll/records/:recordId/line-items/:itemId`** — `@Roles(owner, accountant)`:
   - Chỉ cho phép xóa khoản mục thủ công khi `record.status === 'draft'` (không cho xóa dòng `base_salary` tự động) và tính lại tổng thực lĩnh ngay lập tức.

---

### LUỒNG P5 — QUY TRÌNH PHÊ DUYỆT & KHÓA SỔ TÀI CHÍNH LIÊN HOÀN (`BUSINESS_RULES.md` Mục 5.2)

```mermaid
stateDiagram-v2
    [*] --> draft : Kế toán chạy POST /payroll/generate
    draft --> draft : Thêm/xóa Thưởng, Phụ cấp, Tip hoặc Tính lại
    draft --> pending_review : Kế toán trình duyệt (PATCH /payroll/submit-review)
    pending_review --> draft : Owner trả về sửa lại (action = reject)
    pending_review --> reviewed : Owner phê duyệt (PATCH /payroll/review, action = approve)
    reviewed --> locked : Owner chốt khóa cứng vĩnh viễn (PATCH /payroll/lock)
```

1. **Trình duyệt (`PATCH /api/v1/payroll/submit-review`):** `@Roles(owner, accountant)` — nhận `{ branchId, period }` ➔ kiểm tra toàn bộ phiếu lương của kỳ đang ở `draft` (có ít nhất 1 phiếu), chuyển đồng loạt sang `pending_review`.
2. **Phê duyệt / Trả lại (`PATCH /api/v1/payroll/review`):** `@Roles(owner)` — nhận `{ branchId, period, action: 'approve' | 'reject' }`:
   - `reject` ➔ trả về `draft` để Kế toán chỉnh sửa.
   - `approve` ➔ chuyển sang `reviewed`, ghi `reviewedBy = actor.userId` (từ bước này nhân viên đã có thể xem phiếu lương của mình trên Cổng Nhân viên để phản hồi nếu có thắc mắc trước khi khóa cứng!).
3. **Khóa cứng vĩnh viễn (`PATCH /api/v1/payroll/lock`):** **Chỉ `@Roles(owner)`** — nhận `{ branchId, period }`:
   - **Cổng kiểm tra an toàn trước khi khóa:**
     - Toàn bộ phiếu lương của `(branchId, period)` phải đang ở trạng thái `reviewed`.
     - Kiểm tra qua `LeaveService` không còn đơn nghỉ phép nào đang treo `pending` giao với kỳ `(branchId, period)` (nếu còn ➔ báo lỗi `409 ERR_CONFLICT` yêu cầu duyệt/từ chối dứt điểm đơn phép trước khi khóa sổ).
   - **Giao dịch Đóng băng Liên hoàn 3 Phân hệ (`withAdvisoryLock`):**
     1. **Phân hệ Lương (`payroll_records`):** Chuyển toàn bộ phiếu lương của `(branchId, period)` sang **`status = 'locked'`**, `lockedBy = actor.userId`.
     2. **Phân hệ Chấm công (`attendance_period_locks`):** Gọi `AttendanceSummaryService.ensurePeriodLockedForPayroll(...)` để khóa cứng kỳ công với nhãn `[PAYROLL_LOCKED]`.
     3. **Phân hệ Nghỉ phép (`leave_requests`):** Gọi `LeaveService.lockLeavesForPeriod(...)` để chuyển toàn bộ đơn phép `approved` trong kỳ sang **`LeaveStatus.locked`**.

---

### LUỒNG P6 — HOOK LIÊN PHÂN HỆ KHI KHỞI ĐỘNG (`OnModuleInit`)

Khi `PayrollService` khởi tạo (`onModuleInit`):
1. Đăng ký hàm bảo vệ `AttendanceSummaryService.registerPeriodUnlockGuard(async (tenantId, branchId, period) => ...)` kiểm tra trực tiếp bảng `payroll_records`: hễ có bản ghi `status = 'locked'` trong `(tenantId, branchId, period)` thì **chặn tuyệt đối thao tác mở khóa kỳ công** (`403 ERR_PERIOD_LOCKED`) ngay cả với `owner`.
2. Đăng ký hàm bảo vệ `EmployeeService.registerCompensationPeriodLockGuard(...)`: chặn việc thêm bản ghi lương mới (`POST /employees/:id/compensations`) có ngày hiệu lực `effectiveFrom` lùi vào kỳ lương đã `locked` (`403 ERR_PERIOD_LOCKED`), khép kín cam kết tại `EMPLOYEE_MODULE.md` Luồng E6!

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 5 FILE (`backend/src/modules/payroll/`)

Giữ nguyên 100% cấu trúc 5 file hiện có của dự án, **không cần tạo thêm migration Database nào**:

| File | Trách nhiệm chi tiết |
| :--- | :--- |
| [`dto/generate-payroll.dto.ts`](file:///D:/face-shift-system/backend/src/modules/payroll/dto/generate-payroll.dto.ts) | `GeneratePayrollDto` (P2), `PayrollPeriodActionDto` & `ReviewPayrollPeriodDto` (P5), `FilterPayrollRecordDto` (P3), `CreatePayrollPolicyDto` (P1) |
| [`dto/add-line-item.dto.ts`](file:///D:/face-shift-system/backend/src/modules/payroll/dto/add-line-item.dto.ts) | `AddPayrollLineItemDto` (P4 — thêm thưởng, phụ cấp, tip, hoa hồng, phạt thủ công) |
| [`payroll.controller.ts`](file:///D:/face-shift-system/backend/src/modules/payroll/payroll.controller.ts) | Toàn bộ 10 endpoint `/api/v1/payroll/...` (P1–P5) |
| [`payroll.service.ts`](file:///D:/face-shift-system/backend/src/modules/payroll/payroll.service.ts) | `PayrollService` (`OnModuleInit` + thuật toán tính lương 4 `PayBasis`, tách giai đoạn tăng lương giữa tháng, bất biến Gross/Net, khóa liên hoàn 3 phân hệ) + `PayrollProcessor` (`@Processor('payroll')`) |
| [`payroll.module.ts`](file:///D:/face-shift-system/backend/src/modules/payroll/payroll.module.ts) | Import `TenantModule`, `EmployeeModule`, `AttendanceModule`, `LeaveModule`; đăng ký Controller + Service + Worker; **export `PayrollService`** |

---

## 5. CÁC TRƯỜNG HỢP BIÊN & ĐIỂM CẦN BẠN XÁC NHẬN TRƯỚC KHI CODE

### 5.1. 8 Trường hợp Biên đã xử lý trong thiết kế
1. **Nhân viên nghỉ việc ngày 20 trong tháng:** Vẫn nằm trong danh sách tính lương của tháng đó (nhờ điều kiện `terminationDate >= đầu kỳ`) và chỉ hưởng lương cho các ngày trước `terminationDate`.
2. **Nhân viên được tăng lương từ ngày 16 giữa tháng:** Tự động tách đôi giai đoạn `01..15` (mức cũ) và `16..31` (mức mới) thay vì lấy nhầm mức mới cho cả tháng.
3. **Nhân viên chi nhánh Hà Nội sang làm ca hỗ trợ tại chi nhánh TP.HCM:** Giờ công hỗ trợ tự động gom về phiếu lương duy nhất tại chi nhánh gốc Hà Nội.
4. **Tháng 2 chỉ có 20 ngày làm việc vs Tháng 12 có 23 ngày làm việc (lương `monthly`):** Đi làm đủ lịch tháng luôn nhận tròn 100% mức lương tháng cố định, không bị hụt lương tháng 2 hay dôi lương tháng 12.
5. **Kế toán nhập tay 15 khoản Thưởng/Tip rồi bấm "Tính lại lương nháp" do có 1 người vừa sửa công:** Các khoản `[MANUAL]` được giữ nguyên vẹn, chỉ tính lại phần lương công tự động (`resetManualItems: false`).
6. **Quản lý cửa hàng (`manager`) tò mò gọi API xem lương nhân viên dưới quyền:** Chặn cứng `403 ERR_FORBIDDEN_ROLE` — `manager` chỉ xem được phiếu lương của chính mình.
7. **Cố khóa sổ lương khi vẫn còn đơn xin nghỉ phép đang chờ duyệt (`pending`):** Chặn `409 ERR_CONFLICT` để tránh khóa xong mới phát hiện thiếu ngày phép của nhân viên.
8. **Bảng lương đã `locked`, Owner cố mở khóa kỳ công ở Phân hệ 6 để sửa giờ làm:** Hook `registerPeriodUnlockGuard` chặn cứng `403 ERR_PERIOD_LOCKED`, bảo vệ tính toàn vẹn tuyệt đối giữa Bảng công – Đơn phép – Phiếu lương.

### 5.2. Các Quyết định Thiết kế Đã Chốt (09/12/2026)
- **P-D1 (Database):** Giữ nguyên schema hiện tại (`payroll_policies`, `payroll_records`, `payroll_line_items`), không phát sinh migration mới.
- **P-D2 (Phân quyền bảo mật lương):** Chỉ `owner` và `accountant` lập/xem bảng lương chi nhánh; `manager` và `staff` chỉ xem phiếu lương cá nhân của chính mình khi đã `reviewed` hoặc `locked`; chỉ `owner` duyệt cuối (`review`) và khóa cứng (`lock`).
- **P-D3 (Tham số mặc định an toàn):** OT ngày thường nhân `1.5`, phạt đi trễ mặc định `0` đ/phút, BHXH & Thuế TNCN mặc định `0%` cho tới khi `owner` chủ động tạo chính sách bật lên.
- **P-D4 (Hạch toán liên chi nhánh):** Tách bạch Hỗ trợ tạm thời (gom về chi nhánh gốc theo `Shift.homeBranchId`) và Điều chuyển chính thức (tách phiếu lương theo từng đoạn `EmployeeCompensationHistory.branchId`).
