# ĐẶC TẢ PHÂN HỆ 10: NHẬT KÝ KIỂM TOÁN HỆ THỐNG (SYSTEM AUDIT TRAIL SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/audit/` ⟷ TOÀN BỘ CÁC PHÂN HỆ BACKEND ⟷ WEB ADMIN (REACTJS)

> [!IMPORTANT]
> Đây là **phân hệ nền tảng khép kín mảnh ghép cuối cùng (10/10)** của kiến trúc Backend SaaS Đa khách thuê, chịu trách nhiệm ghi vết bất biến **Ai (`actorId`) — Từ địa chỉ IP nào (`ipAddress`) — Đã làm gì (`CREATE` | `UPDATE` | `DELETE`) — Trên bảng & bản ghi nào (`targetTable`, `targetId`) — Giá trị Trước & Sau thay đổi ra sao (`oldValues` ➔ `newValues`)**.
> Tài liệu đối chiếu nghiêm ngặt với `TECH_RULES.md` (Mục 2.2 Chống phụ thuộc vòng, Mục 3.1 Cô lập Tenant, Mục 3.3 Đặc quyền tối thiểu, Mục 4.1 Bất biến Append-Only), các cam kết chờ tích hợp tại `EMPLOYEE_MODULE.md` (dòng 321 & 505), cùng `backend/prisma/schema.prisma` (dòng 136–142 & 819–836).

> [!NOTE]
> **Trạng thái hợp đồng API:** Danh mục 3 endpoint tra cứu chỉ-đọc (`Read-Only`) của Phân hệ Kiểm toán dưới đây đã được đồng bộ chính thức vào `API_CONTRACT.md` Mục 6.

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã | Luồng nghiệp vụ | Endpoint / Giao diện chính | Thành phần phụ trách | Quyền truy cập |
| :--- | :--- | :--- | :--- | :--- |
| **AU1** | Tự động Bắt ngữ cảnh IP (`TenantContext`) & Ghi Nhật ký Bất biến | `AuditService.record(...)` *(có khử trường mật khẩu/bí mật)* | `CorrelationIdMiddleware` ➔ `TenantContext` ➔ `AuditService` | Nội bộ Backend (`@Global()` Module) |
| **AU2** | Tra cứu & Lọc Nhật ký Kiểm toán Toàn Công ty | `GET /api/v1/audit-logs` | `AuditController` ➔ `AuditService` | **Chỉ `owner`** (Bảo mật lương & phân quyền) |
| **AU3** | Xem Dòng thời gian Thay đổi của 1 Bản ghi Cụ thể & Chi tiết Log | `GET /api/v1/audit-logs/targets/:targetTable/:targetId`<br/>`GET /api/v1/audit-logs/:id` | `AuditController` ➔ `AuditService` | **Chỉ `owner`** |
| **AU4** | Nối dây Ghi Kiểm toán Tự động trên các Thao tác Nhạy cảm | *(Tích hợp vào `tenant`, `employee`, `biometric`, `attendance`, `leave`, `payroll`)* | `AuditService` | Nội bộ Backend |

---

## 1. KIẾN TRÚC DỮ LIỆU & 5 NGUYÊN TẮC BẤT BIẾN

### 1.1. Mô hình Thực thể (`schema.prisma` dòng 136–142 & 819–836)

```mermaid
erDiagram
    TENANT ||--o{ AUDIT_LOG : "cô lập theo doanh nghiệp (onDelete: Restrict)"
    USER ||--o{ AUDIT_LOG : "người thực hiện thao tác (onDelete: Restrict)"

    AUDIT_LOG {
        uuid id PK
        uuid tenant_id FK
        uuid actor_id FK "NOT NULL — Tài khoản User thực hiện"
        enum action "CREATE | UPDATE | DELETE"
        string target_table "Tên bảng vật lý snake_case (VarChar 100)"
        uuid target_id "NOT NULL — UUID bản ghi bị tác động"
        jsonb old_values "nullable — Trạng thái trước khi sửa"
        jsonb new_values "nullable — Trạng thái sau khi sửa"
        string ip_address "nullable — IPv4 / IPv6 tối đa 64 ký tự"
        timestamptz created_at
    }
```

- **Chỉ mục tốc độ cao đã có sẵn:** `@@index([tenantId, targetTable, targetId])` giúp truy vấn lịch sử vòng đời của bất kỳ bản ghi nào (1 hồ sơ nhân sự, 1 hợp đồng lương, 1 phiếu lương, 1 chi nhánh) đạt tốc độ dưới `1ms`.
- **Hai ràng buộc kiểu dữ liệu cực kỳ quan trọng từ `schema.prisma`:**
  1. **`actorId` là `UUID NOT NULL` tham chiếu tới `users.id`:** Bảng `audit_logs` chỉ ghi nhận các thao tác quản trị / nghiệp vụ có định danh tài khoản `User` đăng nhập. *(Các sự kiện quẹt mặt ẩn danh từ máy tính bảng Kiosk dùng khóa `X-Kiosk-Key` không có `userId` đã có 2 bảng kiểm toán chuyên biệt riêng là `face_verification_logs` và `attendance_events`).*
  2. **`targetId` là `@db.Uuid NOT NULL`:** Mọi bản ghi kiểm toán **bắt buộc truyền UUID hợp lệ** vào `targetId` (ví dụ với thao tác duyệt/khóa kỳ lương theo lô `(branchId, period)`, `targetId` lưu UUID của `branchId` và ghi `{ period: "2026-12", affectedRecords }` vào `newValues` — tuyệt đối không truyền chuỗi `"2026-12"` vào cột `targetId` để tránh lỗi cú pháp UUID của PostgreSQL!).

### 1.2. Năm Nguyên tắc An toàn Kiểm toán (`TECH_RULES.md`)

1. **Bất biến Tuyệt đối — Append-Only (`TECH_RULES.md` Mục 4.1):**
   - `AuditController` **chỉ mở các API `GET` (Read-Only)**.
   - `AuditService` chỉ thực hiện lệnh `INSERT`, tuyệt đối **CẤM** viết bất kỳ hàm `UPDATE` hay `DELETE` nào trên bảng `audit_logs`. Ngay cả Chủ sở hữu (`owner`) cũng không thể xóa hay sửa lại dấu vết lịch sử.
2. **Tự động Che giấu Thông tin Bí mật (`Sensitive Data Redaction`):**
   - Trước khi lưu JSON vào `oldValues` và `newValues`, `AuditService` tự động quét đệ quy và thay thế giá trị của mọi khóa nhạy cảm bằng `"[REDACTED]"`:
     `password`, `passwordHash`, `apiKey`, `apiKeyHash`, `accessToken`, `refreshToken`, `refreshTokenHash`, `idToken`, `googleSubject`, `descriptor` *(mảng 512 chiều khuôn mặt)*.
3. **Thu thập Địa chỉ IP Không Xâm lấn (`Non-Invasive IP Capture` qua `AsyncLocalStorage`):**
   - Mở rộng `CorrelationIdMiddleware` và `TenantContext` (`src/common/context/tenant-context.ts`) để tự động trích xuất địa chỉ IP thực của Client (`X-Forwarded-For` phần tử đầu hoặc `req.ip`, cắt gọn an toàn 64 ký tự) ngay từ cửa ngõ HTTP.
   - Nhờ đó mọi Service ở tầng sâu gọi `AuditService.record(...)` đều tự động đính kèm đúng `ipAddress`, `tenantId`, `actorId` mà **không phải sửa chữ ký hàm của hàng chục Controller**!
4. **Quyền Xem Đặc quyền Tối thiểu — Chỉ `owner` (`TECH_RULES.md` Mục 3.3 & `EMPLOYEE_MODULE.md` Mục 2.1):**
   - Vì `audit_logs` lưu ảnh chụp thay đổi của cả **mức lương hợp đồng (`rate`), phiếu lương (`payroll_records`), phân quyền tài khoản (`user_branch_roles`) và cấu hình công ty**, việc cho phép `manager` xem nhật ký kiểm toán sẽ làm lộ mức lương của nhân sự (vi phạm quy tắc bảo mật lương ở Phân hệ 3 và Phân hệ 8).
   - Do đó toàn bộ API tra cứu `audit_logs` **chỉ mở duy nhất cho `@Roles(BranchRole.owner)`**.
5. **Kiến trúc Module Toàn cục Không Phụ thuộc Vòng (`@Global() AuditModule` — `TECH_RULES.md` Mục 2.2):**
   - `AuditModule` không import bất kỳ phân hệ nghiệp vụ nào (đứng độc lập ở đáy đồ thị phụ thuộc) và được đánh dấu `@Global()`, giúp mọi phân hệ khác gọi `AuditService.record(...)` theo đúng 1 chiều mà không bao giờ xảy ra Circular Dependency.

---

## 2. DANH MỤC CÁC THAO TÁC TRỌNG YẾU ĐƯỢC GHI VẾT TỰ ĐỘNG (LUỒNG AU4)

Đáp ứng trọn vẹn các cam kết tại `EMPLOYEE_MODULE.md` (dòng 321 & 505) và bao phủ toàn bộ thao tác nhạy cảm về Tổ chức, Nhân sự, Chấm công, Nghỉ phép và Tài chính:

| Phân hệ | Bảng đích (`targetTable`) | Hành động (`action`) | Sự kiện nghiệp vụ được ghi vết | Nội dung `oldValues` ➔ `newValues` tiêu biểu |
| :--- | :--- | :---: | :--- | :--- |
| **1. Auth** | `users` | `UPDATE` | Người dùng tự thay đổi mật khẩu cá nhân (`/auth/change-password`) | `null` ➔ `{ selfPasswordChanged: true, authVersion }` |
| **2. Tenant** | `tenant_settings` | `UPDATE` | Cập nhật ngưỡng nhận diện mặt / giờ tự đóng ca | `{ faceMatchThreshold, maxFaceRetries, autoClockoutHours }` cũ ➔ mới |
| **2. Tenant** | `branches` | `CREATE` / `UPDATE` / `DELETE` | Tạo mới, sửa cấu hình hoặc đóng cửa (xóa mềm) chi nhánh | Thông số chi nhánh; khi xóa mềm ghi `newValues: { deletedAt }` |
| **2. Tenant** | `departments` | `CREATE` / `UPDATE` / `DELETE` | Tạo mới, đổi tên/mã hoặc xóa phòng ban trống | Thông tin `{ code, name, branchId }` cũ ➔ mới |
| **2. Tenant** | `holidays` | `CREATE` / `UPDATE` / `DELETE` | Tạo mới, chỉnh sửa hoặc xóa ngày nghỉ lễ & hệ số nhân lương lễ | `{ name, startDate, endDate, isPaid, multiplierRate, branchId }` |
| **3. Employee** | `employees` | `CREATE` / `UPDATE` / `DELETE` | Tạo hồ sơ, sửa thông tin, **đổi trạng thái / nghỉ việc**, **điều chuyển chi nhánh**, lưu trữ hồ sơ | Đổi trạng thái: `{ status }` ➔ `{ status, terminationDate }`; Điều chuyển: `{ branchId }` ➔ `{ branchId, effectiveDate }` |
| **3. Employee** | `employee_compensation_history` | `CREATE` | Thêm mức lương / hợp đồng lao động mới | `null` ➔ `{ contractType, payBasis, rate, effectiveFrom }` |
| **3. Employee** | `users` | `CREATE` / `UPDATE` | Cấp tài khoản đăng nhập, đổi vai trò chi nhánh hoặc đặt lại mật khẩu | `{ roles }` cũ ➔ `{ email, roles, passwordChanged: true/false }` *(không lưu hash)* |
| **4. Biometric** | `kiosks` | `UPDATE` / `DELETE` | Tạm khóa / kích hoạt lại hoặc gỡ bỏ thiết bị Kiosk | `{ status }` cũ ➔ `{ status, deletedAt }` |
| **6. Attendance** | `daily_attendance_summaries` | `UPDATE` | Quản lý điều chỉnh / bổ sung công tay | `beforeSnapshot` ➔ `{ ...afterSnapshot, reason }` |
| **6. Attendance** | `attendance_period_locks` | `CREATE` / `DELETE` | Khóa sổ hoặc mở khóa khẩn cấp kỳ chấm công | `null` ➔ `{ branchId, period, note }` (hoặc ngược lại khi mở khóa) |
| **7. Leave** | `employee_leave_balances` | `CREATE` / `UPDATE` | Quản lý thiết lập / chỉnh tổng quỹ phép năm | `{ totalAccrued }` cũ ➔ `{ year, totalAccrued, remainingDays }` |
| **7. Leave** | `leave_requests` | `UPDATE` | Quản lý duyệt / từ chối / thu hồi đơn nghỉ phép | `{ status: "pending" }` ➔ `{ status, reviewNote }` |
| **8. Payroll** | `payroll_policies` | `CREATE` | Chủ sở hữu ban hành tham số chính sách lương mới | `null` ➔ `{ type, rate, effectiveFrom }` |
| **8. Payroll** | `payroll_records` | `UPDATE` | **Thêm/xóa khoản thưởng-phạt-tip-phụ cấp thủ công**; Tính lại nháp xóa khoản thủ công; Trình duyệt / Phê duyệt / **Khóa cứng kỳ lương** | Sửa lương thủ công: `{ grossAmount, totalDeductions, netAmount }` cũ ➔ `{ addedItem / removedItem, grossAmount, totalDeductions, netAmount }` mới |

---

## 3. CHI TIẾT CÁC LUỒNG & API TRA CỨU

### LUỒNG AU1 — GHI NHẬT KÝ KIỂM TOÁN NỘI BỘ (`AuditService.record`)

```mermaid
flowchart LR
    Req["HTTP Request (X-Forwarded-For / req.ip)"] --> MW["CorrelationIdMiddleware<br/>Lưu ipAddress vào TenantContext"]
    MW --> Svc["Service Nghiệp vụ hoàn tất ghi DB"]
    Svc --> Aud["AuditService.record({ action, targetTable, targetId, oldValues, newValues })"]
    Aud --> San["Khử đệ quy các khóa nhạy cảm -> '[REDACTED]'"]
    San --> DB["INSERT bất biến vào audit_logs (try/catch cô lập lỗi)"]
```

- **Cơ chế cô lập lỗi (Fault-Isolated):** Giống Phân hệ 9, thao tác ghi `audit_logs` sau khi giao dịch chính đã thành công được bọc an toàn để không bao giờ ném lỗi ngược làm hỏng phản hồi của người dùng; đồng thời hỗ trợ tham số tùy chọn `tx?: Prisma.TransactionClient` khi cần ghi chung trong cùng 1 Transaction.

---

### LUỒNG AU2 — TRA CỨU & LỌC NHẬT KÝ KIỂM TOÁN (`GET /api/v1/audit-logs`)

- **Quyền truy cập:** `@Roles(BranchRole.owner)`
- **Bộ lọc (`FilterAuditLogDto` — khớp khung thiết kế trong `dto/filter-audit-log.dto.ts`):**

| Tham số Query | Kiểu | Mô tả |
| :--- | :--- | :--- |
| `actorId` | UUID (tùy chọn) | Lọc theo tài khoản `User` thực hiện hành động |
| `targetTable` | string (tùy chọn) | Lọc theo tên bảng (ví dụ: `employees`, `payroll_records`, `daily_attendance_summaries`) |
| `targetId` | UUID (tùy chọn) | Lọc theo đúng UUID của đối tượng bị tác động |
| `action` | `AuditAction` (tùy chọn) | `CREATE` \| `UPDATE` \| `DELETE` |
| `startDate` | `YYYY-MM-DD` (tùy chọn) | Từ ngày (tối đa 92 ngày mỗi lần truy vấn) |
| `endDate` | `YYYY-MM-DD` (tùy chọn) | Đến ngày |
| `search` | string (tùy chọn) | Tìm kiếm theo email / họ tên người thực hiện hoặc tên bảng |
| `page`, `limit` | int | Mặc định `page = 1`, `limit = 20` (tối đa `100`) |

- **Dữ liệu trả về:** Mỗi dòng nhật ký đính kèm thông tin tóm tắt an toàn của người thực hiện `actor: { id, email, fullName, employeeCode }` (không bao giờ trả `passwordHash`, `authVersion`, `googleSubject`), sắp xếp `createdAt DESC`.

---

### LUỒNG AU3 — DÒNG THỜI GIAN ĐỐI TƯỢNG & CHI TIẾT LOG

1. **`GET /api/v1/audit-logs/targets/:targetTable/:targetId`** — `@Roles(BranchRole.owner)`:
   - Tận dụng trực tiếp chỉ mục `@@index([tenantId, targetTable, targetId])` để hiển thị tab **"Lịch sử chỉnh sửa"** ngay bên dưới trang chi tiết Nhân sự / Chi nhánh / Phiếu lương trên Web Admin.
2. **`GET /api/v1/audit-logs/:auditLogId`** — `@Roles(BranchRole.owner)`:
   - Xem chi tiết đầy đủ `oldValues` và `newValues` của 1 bản ghi kiểm toán thuộc `tenantId` (không thấy ➔ `404 ERR_NOT_FOUND`).

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 4 FILE (`backend/src/modules/audit/`)

Giữ nguyên 100% cấu trúc 4 file đã tạo sẵn trong dự án, không sinh file thừa:

| File | Trách nhiệm chi tiết |
| :--- | :--- |
| [`dto/filter-audit-log.dto.ts`](file:///D:/face-shift-system/backend/src/modules/audit/dto/filter-audit-log.dto.ts) | `FilterAuditLogDto` (`actorId?`, `targetTable?`, `targetId?`, `action?`, `startDate?`, `endDate?`, `page`, `limit`) + hằng số chuẩn `AUDIT_TABLES` |
| [`audit.service.ts`](file:///D:/face-shift-system/backend/src/modules/audit/audit.service.ts) | `AuditService` (`record`, bộ lọc khử dữ liệu nhạy cảm `sanitizePayload`, tự đọc `ipAddress` từ `TenantContext`, truy vấn phân trang & timeline đối tượng) |
| [`audit.controller.ts`](file:///D:/face-shift-system/backend/src/modules/audit/audit.controller.ts) | 3 endpoint chỉ-đọc tại `/api/v1/audit-logs` (`GET /`, `GET /targets/:targetTable/:targetId`, `GET /:id`), khóa quyền `@Roles(BranchRole.owner)` |
| [`audit.module.ts`](file:///D:/face-shift-system/backend/src/modules/audit/audit.module.ts) | `@Global() @Module` đăng ký `AuditController` + `AuditService` và **export `AuditService`** cho toàn hệ thống |

*(Kèm mở rộng nhẹ 5 dòng lưu `ipAddress` trong `TenantContext` và `CorrelationIdMiddleware`).*

---

## 5. CÁC QUYẾT ĐỊNH THIẾT KẾ ĐÃ CHỐT (11/12/2026)

1. **AU-D1 (Database):** Giữ nguyên bảng `audit_logs`, enum `AuditAction` và chỉ mục `@@index([tenantId, targetTable, targetId])` hiện tại, không phát sinh migration mới.
2. **AU-D2 (Phân quyền xem nhật ký kiểm toán):** Chỉ **`owner`** được truy vấn `audit_logs` để bảo mật tuyệt đối lịch sử thay đổi mức lương và phân quyền.
3. **AU-D3 (Nối dây tự động toàn hệ thống — Luồng AU4):** Nối dây ghi `audit_logs` tự động trên toàn bộ 6 phân hệ (`tenant`, `employee`, `biometric`, `attendance`, `leave`, `payroll` — bao gồm đầy đủ mọi thao tác thêm/xóa khoản mục lương thủ công).
