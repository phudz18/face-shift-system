# ĐẶC TẢ PHÂN HỆ 3: HỒ SƠ NHÂN SỰ (EMPLOYEE MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/employee/` ⟷ WEB ADMIN (REACTJS) ⟷ MOBILE (FLUTTER)

> [!IMPORTANT]
> Tài liệu này đặc tả quy tắc nghiệp vụ, phân quyền, ràng buộc dữ liệu và các luồng xử lý của **Phân hệ 3 (`employee/`)**. Nội dung dựa trên `API_CONTRACT.md`, `BUSINESS_RULES.md`, `TECH_RULES.md`, `AUTH_MODULE.md`, `TENANT_MODULE.md` và đối chiếu trực tiếp với `backend/prisma/schema.prisma` + 2 migration hiện có (model `Employee`, `EmployeeCompensationHistory`, `User`, `UserBranchRole`).

> [!NOTE]
> `BUSINESS_RULES.md` **không có mục riêng** cho hồ sơ nhân sự. Các quy tắc trong tài liệu này được gắn nhãn nguồn:
> - **[Tài liệu]**: lấy trực tiếp từ các tài liệu hoặc ràng buộc DB hiện có.
> - **[Đề xuất]**: do tài liệu này đề xuất để luồng chạy được, **cần bạn duyệt** (tổng hợp ở Mục 7).

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã | Luồng nghiệp vụ | Endpoint | Quyền | Có trong `API_CONTRACT.md`? |
| :--- | :--- | :--- | :--- | :--- |
| **E1** | Danh sách nhân viên (lọc, tìm kiếm, phân trang) | `GET /api/v1/employees` | `owner`, `manager`, `accountant` | **Có** |
| **E2** | Xem chi tiết hồ sơ nhân viên | `GET /api/v1/employees/:employeeId` | Mọi role (theo phạm vi) | Chưa |
| **E3** | Tạo hồ sơ nhân viên (kèm tạo tài khoản tùy chọn) | `POST /api/v1/employees` | `owner`, `manager` (đúng chi nhánh) | **Có** |
| **E4** | Cập nhật thông tin cá nhân & phòng ban | `PATCH /api/v1/employees/:employeeId` | `owner`, `manager` (đúng chi nhánh) | Chưa |
| **E5** | Thay đổi trạng thái (chính thức / đình chỉ / nghỉ việc) | `PATCH /api/v1/employees/:employeeId/status` | `owner`, `manager` (đúng chi nhánh) | Chưa |
| **E6** | Lịch sử & cập nhật lương / hợp đồng | `GET`, `POST /api/v1/employees/:employeeId/compensations` | `owner`, `accountant` (đúng chi nhánh) | Chưa |
| **E7** | Cấp & quản lý tài khoản đăng nhập, vai trò | `POST`, `PATCH /api/v1/employees/:employeeId/account` | `owner`; `manager` chỉ với role `staff` | Chưa |
| **E8** | Điều chuyển nhân viên sang chi nhánh khác | `PATCH /api/v1/employees/:employeeId/transfer` | `owner` | Chưa |
| **E9** | Lưu trữ (xóa mềm) hồ sơ đã nghỉ việc | `DELETE /api/v1/employees/:employeeId` | `owner` | Chưa |
| **E10** | API nội bộ cho các phân hệ khác | *(hàm export từ `EmployeeService`)* | Nội bộ Backend | — |

---

## 1. KIẾN TRÚC DỮ LIỆU & NGUYÊN TẮC CỐT LÕI

### 1.1. Mô hình dữ liệu liên quan (đúng theo `schema.prisma`)

```mermaid
erDiagram
    BRANCH ||--o{ EMPLOYEE : "có nhiều nhân viên"
    DEPARTMENT |o--o{ EMPLOYEE : "nhân viên thuộc phòng ban (tùy chọn)"
    EMPLOYEE ||--o{ EMPLOYEE_COMPENSATION_HISTORY : "lịch sử lương"
    EMPLOYEE |o--o| USER : "tối đa 1 tài khoản"
    USER ||--o{ USER_BRANCH_ROLE : "vai trò theo chi nhánh"

    EMPLOYEE {
        uuid id PK
        uuid tenant_id FK
        uuid branch_id FK "RESTRICT"
        uuid department_id FK "nullable, SET NULL"
        string employee_code "VarChar(50), unique theo tenant_id"
        enum status "active | probation | suspended | terminated (mặc định probation)"
        string full_name "VarChar(255)"
        string gender "VarChar(10), nullable"
        date dob "nullable"
        string phone "VarChar(20), nullable"
        date employment_start_date "NOT NULL"
        date termination_date "nullable"
        timestamptz deleted_at "Soft Delete"
    }
    EMPLOYEE_COMPENSATION_HISTORY {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid employee_id FK "RESTRICT"
        string contract_type "VarChar(50): full_time, part_time, intern"
        enum pay_basis "hourly | daily | shift | monthly"
        decimal rate "Decimal(15,2)"
        date effective_from "NOT NULL"
        date effective_to "nullable = đang áp dụng"
    }
    USER {
        uuid id PK
        uuid tenant_id FK
        uuid employee_id FK "unique, nullable, SET NULL"
        string email "unique toàn hệ thống"
        string password_hash "nullable (chỉ đăng nhập Google)"
        int auth_version "tăng để thu hồi token"
        timestamptz deleted_at
    }
    USER_BRANCH_ROLE {
        uuid id PK
        uuid user_id FK "CASCADE"
        uuid branch_id FK "NULL = toàn công ty"
        enum role "owner | manager | accountant | staff"
    }
```

### 1.2. Nguyên tắc bắt buộc
1. **Cô lập Tenant** [Tài liệu — `TECH_RULES.md` Mục 3.1]: `tenantId` chỉ lấy từ `@CurrentTenant()`. Mọi truy vấn `employee`, `employeeCompensationHistory`, `user`, `userBranchRole` đều phải lọc theo `tenantId` (riêng `user_branch_roles` không có cột `tenant_id` → lọc qua `user.tenantId`).
2. **Xóa mềm** [Tài liệu — `TECH_RULES.md` Mục 4.2]: không bao giờ `DELETE` vật lý `employees`. Mọi truy vấn đọc mặc định có `deletedAt: null` (trừ khi tra cứu lịch sử).
3. **Lịch sử lương bất biến** [Đề xuất, dựa trên tinh thần Append-Only của `TECH_RULES.md` Mục 4.1]: không sửa/xóa bản ghi `employee_compensation_history` đã tạo; mọi điều chỉnh là **thêm bản ghi mới** và đóng bản ghi cũ bằng `effective_to`.
4. **Ranh giới Module** [Tài liệu — `TECH_RULES.md` Mục 2.1]:
   - Kiểm tra chi nhánh/phòng ban **bắt buộc** gọi `TenantService.getActiveBranchOrThrow()` và `TenantService.assertDepartmentInBranch()` (đã export ở Phân hệ 2).
   - Thu hồi phiên **bắt buộc** gọi `AuthService.revokeAllSessions()` (đã export ở Phân hệ 1, Luồng L7 của `AUTH_MODULE.md`).
   - Các phân hệ sau (`biometric`, `shift`, `attendance`, `leave`, `payroll`) **không được** đọc thẳng bảng `employees` mà gọi qua `EmployeeService` (Luồng E10).
5. **Ghi = Transaction** [Tài liệu — `TECH_RULES.md` Mục 2.3]: các luồng ghi nhiều bảng (E3 kèm tài khoản, E6, E7, E8) chạy trong `prisma.$transaction()`.
6. **Ngày tháng** [Tài liệu — `TECH_RULES.md` Mục 5.4]: các cột `dob`, `employment_start_date`, `termination_date`, `effective_from`, `effective_to` là kiểu `DATE`. API nhận/trả chuỗi `YYYY-MM-DD`. Khái niệm "hôm nay" (để xác định lương đang áp dụng, kiểm tra ngày tương lai…) tính theo **múi giờ của chi nhánh** (`branch.timezone`), không theo giờ máy chủ.

---

## 2. MA TRẬN PHÂN QUYỀN & PHẠM VI DỮ LIỆU

### 2.1. Ma trận quyền [Đề xuất]

| Thao tác | `owner` | `manager` | `accountant` | `staff` |
| :--- | :---: | :---: | :---: | :---: |
| E1 — Xem danh sách | Toàn công ty | Chi nhánh được gán | Chi nhánh được gán | Không |
| E2 — Xem chi tiết | Tất cả | Chi nhánh được gán | Chi nhánh được gán | **Chỉ bản thân** |
| E3 — Tạo hồ sơ | Có | Chi nhánh được gán | Không | Không |
| E4 — Sửa thông tin | Có | Chi nhánh được gán | Không | Không |
| E5 — Đổi trạng thái | Có | Chi nhánh được gán | Không | Không |
| E6 — Xem lương | Có | **Không** | Chi nhánh được gán | **Chỉ bản thân** |
| E6 — Cập nhật lương | Có | **Không** | Chi nhánh được gán | Không |
| E7 — Cấp/sửa tài khoản | Mọi role | Chỉ role `staff` tại chi nhánh được gán | Không | Không |
| E8 — Điều chuyển | Có | Không | Không | Không |
| E9 — Lưu trữ hồ sơ | Có | Không | Không | Không |

**Quy tắc tự bảo vệ** [Đề xuất]: không ai được tự đổi **trạng thái**, **lương** hoặc **vai trò** của chính mình (so sánh `employee.id` với `user.employeeId` trong token) → `403 ERR_FORBIDDEN_ROLE`.

### 2.2. Kiểm tra phạm vi chi nhánh phải làm ở Service

> [!WARNING]
> `RolesGuard` hiện tại (`src/common/guards/roles.guard.ts`) chỉ so khớp chi nhánh khi request có `branchId` (params/query/body/header `X-Branch-Id`). Các route dạng `/employees/:employeeId` **không có** `branchId` nên **mọi `manager`/`accountant` đều qua Guard**, kể cả khi nhân viên thuộc chi nhánh khác.
>
> Vì vậy `EmployeeService` **bắt buộc** tự kiểm tra: đọc nhân viên → lấy `employee.branchId` → đối chiếu với `user.branchRoles`. Không đạt → `403 ERR_FORBIDDEN_ROLE`. Tương tự, E1 khi không truyền `branchId` phải tự giới hạn danh sách trong các chi nhánh của người gọi.

Hàm dùng chung đề xuất: `resolveAccessibleBranchIds(user, allowedRoles)` → trả `'ALL'` nếu là `owner`, ngược lại trả danh sách `branchId` mà người dùng có một trong các role yêu cầu.

---

## 3. CHI TIẾT TỪNG LUỒNG

### LUỒNG E1 — DANH SÁCH NHÂN VIÊN

**Endpoint:** `GET /api/v1/employees` *(đã có trong `API_CONTRACT.md` Mục 6)*
**Quyền:** `@Roles(owner, manager, accountant)`

**Query (`FilterEmployeeDto` — kế thừa `PaginationDto`):** [Tài liệu — khung DTO ban đầu `{ branchId, departmentId, status, page, limit }`]
| Trường | Kiểu | Ràng buộc |
| :--- | :--- | :--- |
| `branchId` | UUID | Tùy chọn. Phải nằm trong phạm vi chi nhánh của người gọi |
| `departmentId` | UUID | Tùy chọn |
| `status` | enum | Tùy chọn: `active`, `probation`, `suspended`, `terminated` |
| `search` | string | Tùy chọn, tìm không phân biệt hoa thường trên `fullName`, `employeeCode`, `phone` |
| `page`, `limit` | int | Mặc định `1` / `20`, tối đa `100` |

**Các bước xử lý:**
1. Tính phạm vi chi nhánh của người gọi (Mục 2.2).
2. Nếu có `branchId` mà nằm ngoài phạm vi → `403 ERR_FORBIDDEN_ROLE`.
3. Điều kiện bắt buộc: `tenantId`, `deletedAt: null`, `branchId IN phạm vi`.
4. Đếm tổng và lấy trang dữ liệu, sắp xếp `employeeCode ASC`, kèm `branch` (id, code, name), `department` (id, code, name) và cờ `hasAccount` (có bản ghi `users` liên kết hay không).
5. Trả `PaginatedResult` để `TransformInterceptor` đóng gói `meta`.

> [!IMPORTANT]
> Danh sách **không trả về lương** (`rate`) để tránh lộ dữ liệu nhạy cảm cho `manager`.

**Ví dụ một phần tử trong `data`:**
```json
{
  "id": "employee-uuid",
  "employeeCode": "NV001",
  "fullName": "Trần Quản Lý",
  "status": "active",
  "phone": "0901000001",
  "employmentStartDate": "2026-01-01",
  "branch": { "id": "branch-uuid", "code": "HQ_HN", "name": "Trụ sở chính Hà Nội" },
  "department": { "id": "dept-uuid", "code": "OPS", "name": "Vận hành & Quản trị" },
  "hasAccount": true
}
```

---

### LUỒNG E2 — XEM CHI TIẾT HỒ SƠ

**Endpoint:** `GET /api/v1/employees/:employeeId`
**Quyền:** mọi role đã đăng nhập, phạm vi theo Mục 2.1 (`staff` chỉ xem được khi `employeeId === user.employeeId`).

**Các bước xử lý:**
1. Tìm nhân viên theo `{ id, tenantId, deletedAt: null }`. Không thấy → `404 ERR_NOT_FOUND`.
2. Kiểm tra phạm vi (Mục 2.2). Không đạt → `403 ERR_FORBIDDEN_ROLE`.
3. Trả hồ sơ gồm: thông tin cá nhân, chi nhánh, phòng ban, và:
   - `account`: `{ userId, email, hasPassword, hasGoogleLinked, branchRoles }` hoặc `null`. **Không bao giờ** trả `passwordHash`, `googleSubject`, `authVersion`.
   - `currentCompensation`: chỉ trả khi người xem có quyền xem lương (Mục 2.1), ngược lại là `null`.

---

### LUỒNG E3 — TẠO HỒ SƠ NHÂN VIÊN

**Endpoint:** `POST /api/v1/employees` *(đã có trong `API_CONTRACT.md` Mục 6)*
**Quyền:** `@Roles(owner, manager)` — `branchId` nằm trong body nên `RolesGuard` tự kiểm tra `manager` đúng chi nhánh.

**Request (`CreateEmployeeDto`):**
```json
{
  "employeeCode": "NV003",
  "fullName": "Lê Thu Ngân",
  "branchId": "branch-uuid",
  "departmentId": "dept-uuid",
  "gender": "female",
  "dob": "2000-05-20",
  "phone": "0901000003",
  "employmentStartDate": "2026-12-01",
  "status": "probation",
  "account": {
    "email": "thungan@faceshift.vn",
    "password": "TamThoi@123",
    "roles": [{ "branchId": "branch-uuid", "role": "staff" }]
  }
}
```

**Ràng buộc dữ liệu:**
| Trường | Bắt buộc | Ràng buộc | Nguồn |
| :--- | :--- | :--- | :--- |
| `employeeCode` | **Có** | 1–50 ký tự, `trim().toUpperCase()`, chỉ chữ/số/`_`/`-` | [Tài liệu] độ dài; [Đề xuất] định dạng |
| `fullName` | **Có** | 1–255 ký tự, `trim()` | [Tài liệu] |
| `branchId` | **Có** | UUID chi nhánh đang hoạt động của tenant | [Tài liệu] |
| `departmentId` | Không | UUID, phải thuộc đúng `branchId` | [Tài liệu] `TenantService.assertDepartmentInBranch` |
| `gender` | Không | `male` \| `female` \| `other` (tối đa 10 ký tự) | [Đề xuất] — DB chỉ là `VarChar(10)` |
| `dob` | Không | `YYYY-MM-DD`, trước ngày hiện tại | [Đề xuất] |
| `phone` | Không | Tối đa 20 ký tự, chỉ số và `+` | [Tài liệu] độ dài; [Đề xuất] định dạng |
| `employmentStartDate` | **Có** | `YYYY-MM-DD` | [Tài liệu] cột `NOT NULL` |
| `status` | Không | Chỉ `probation` hoặc `active` khi tạo mới. Mặc định `probation` | [Tài liệu] mặc định DB; [Đề xuất] giới hạn |
| `account` | Không | Xem Luồng E7 | [Đề xuất] |

**Các bước xử lý:**

```mermaid
sequenceDiagram
    participant C as Web Admin
    participant E as EmployeeService
    participant T as TenantService
    participant D as PostgreSQL
    C->>E: POST /employees
    E->>T: getActiveBranchOrThrow(tenantId, branchId)
    opt Có departmentId
        E->>T: assertDepartmentInBranch(tenantId, branchId, departmentId)
    end
    E->>D: Kiểm tra trùng employeeCode trong tenant (kể cả hồ sơ đã lưu trữ)
    opt Có account
        E->>E: Kiểm tra quyền cấp role (E7)
        E->>D: Kiểm tra trùng email
    end
    E->>D: $transaction: tạo employee (+ user + user_branch_roles)
    E-->>C: 201 Hồ sơ vừa tạo
```

1. Kiểm tra chi nhánh và phòng ban qua `TenantService`.
2. Kiểm tra `employeeCode` chưa tồn tại trong tenant — **tính cả hồ sơ đã xóa mềm**, vì ràng buộc DB `unique(tenant_id, employee_code)` không loại trừ `deleted_at`. Trùng → `409 ERR_CONFLICT`.
3. Nếu có `account`: áp dụng toàn bộ quy tắc của Luồng E7 (email, mật khẩu, quyền cấp role).
4. Trong **một transaction**: tạo `employee`, sau đó (nếu có) tạo `user` (`passwordHash = bcrypt`, `employeeId` = hồ sơ vừa tạo) và các `user_branch_roles`.
5. Nếu 2 request trùng mã/email chạy cùng lúc, lỗi `P2002` của DB được `PrismaExceptionFilter` chuyển thành `409`.
6. Trả `201 Created` với cấu trúc giống E2.

> [!NOTE]
> Lương **không** nhập trong E3 mà nhập qua E6, để toàn bộ thay đổi lương đi qua một luồng có kiểm soát và có lịch sử.

---

### LUỒNG E4 — CẬP NHẬT THÔNG TIN CÁ NHÂN & PHÒNG BAN

**Endpoint:** `PATCH /api/v1/employees/:employeeId`
**Quyền:** `@Roles(owner, manager)` + kiểm tra phạm vi ở Service.

**Request (`UpdateEmployeeDto`):** cập nhật một phần các trường `fullName`, `gender`, `dob`, `phone`, `departmentId`, `employmentStartDate`, `employeeCode`.

**Không cho phép sửa qua luồng này** [Đề xuất]:
| Trường | Lý do | Dùng luồng |
| :--- | :--- | :--- |
| `branchId` | Ảnh hưởng vai trò, ca làm, thiết bị, lương theo chi nhánh | E8 |
| `status`, `terminationDate` | Cần quy tắc chuyển trạng thái và thu hồi phiên | E5 |

**Các bước xử lý:**
1. Tìm hồ sơ, kiểm tra phạm vi. Hồ sơ `terminated` → chỉ cho sửa `phone`, `fullName` [Đề xuất].
2. `departmentId`: gửi UUID → phải thuộc `employee.branchId`; gửi `null` → bỏ khỏi phòng ban.
3. `employeeCode` đổi → kiểm tra trùng như E3.
4. `employmentStartDate` đổi → không được sau `effectiveFrom` của bản ghi lương sớm nhất (nếu có), và không sau `terminationDate`.

---

### LUỒNG E5 — THAY ĐỔI TRẠNG THÁI NHÂN VIÊN

**Endpoint:** `PATCH /api/v1/employees/:employeeId/status`
**Quyền:** `@Roles(owner, manager)` + kiểm tra phạm vi + quy tắc tự bảo vệ (Mục 2.1).

**Request:**
```json
{ "status": "terminated", "terminationDate": "2026-12-31" }
```

**Sơ đồ chuyển trạng thái** [Đề xuất]:

```mermaid
stateDiagram-v2
    [*] --> probation : Tạo mới (mặc định)
    [*] --> active : Tạo mới (chính thức ngay)
    probation --> active : Kết thúc thử việc
    probation --> suspended : Đình chỉ
    active --> suspended : Đình chỉ
    suspended --> active : Khôi phục
    probation --> terminated : Nghỉ việc
    active --> terminated : Nghỉ việc
    suspended --> terminated : Nghỉ việc
    terminated --> [*]
```

- Chuyển trạng thái không có trong sơ đồ → `400 ERR_VALIDATION`.
- `terminated` là trạng thái cuối, không khôi phục được.
- `terminationDate` **bắt buộc** khi chuyển sang `terminated`, phải `>= employmentStartDate`; với các trạng thái khác thì không được gửi.

**Hệ quả bắt buộc theo từng trạng thái:**
| Chuyển sang | Hệ quả | Nguồn |
| :--- | :--- | :--- |
| `suspended` | Gọi `AuthService.revokeAllSessions(userId, tenantId)` nếu có tài khoản | [Tài liệu] `AUTH_MODULE.md` L7 |
| `terminated` | Ghi `terminationDate`; đóng bản ghi lương đang mở (`effectiveTo = terminationDate`); gọi `revokeAllSessions` | [Tài liệu] L7; [Đề xuất] đóng lương |
| `terminated` | Xóa vật lý mẫu khuôn mặt + ghi `biometric_deletion_logs` | [Tài liệu] `BUSINESS_RULES.md` Mục 3.1 — **thực hiện khi có Phân hệ Sinh trắc học** (xem Mục 5.2) |
| `terminated` | Hủy các ca làm trong tương lai | [Đề xuất] — **thực hiện khi có Phân hệ Ca** |
| `active` (từ `suspended`) | Không cần thu hồi; nhân viên đăng nhập lại bình thường | [Tài liệu] Auth kiểm tra `status IN (active, probation)` |

> [!NOTE]
> Bảng `employees` **không có cột lý do** đổi trạng thái. Nếu cần lưu lý do, ghi vào `audit_logs.new_values` khi Phân hệ Audit được triển khai.

---

### LUỒNG E6 — LỊCH SỬ & CẬP NHẬT LƯƠNG / HỢP ĐỒNG

#### 6.1. Xem lịch sử lương
- **Endpoint:** `GET /api/v1/employees/:employeeId/compensations`
- **Quyền:** `owner`, `accountant` (đúng chi nhánh), hoặc chính nhân viên đó.
- **Trả về:** danh sách sắp xếp `effectiveFrom DESC` và trường `current` = bản ghi có `effectiveFrom <= hôm nay` và (`effectiveTo` là `null` hoặc `>= hôm nay`), "hôm nay" tính theo múi giờ chi nhánh.

#### 6.2. Cập nhật lương (thêm bản ghi mới)
- **Endpoint:** `POST /api/v1/employees/:employeeId/compensations`
- **Quyền:** `@Roles(owner, accountant)` + kiểm tra phạm vi + quy tắc tự bảo vệ.

**Request (`UpdateCompensationDto`):** [Tài liệu — khung DTO ban đầu `{ contractType, payBasis, rate, effectiveFrom }`]
```json
{
  "contractType": "full_time",
  "payBasis": "monthly",
  "rate": 12000000,
  "effectiveFrom": "2027-01-01"
}
```

| Trường | Ràng buộc | Nguồn |
| :--- | :--- | :--- |
| `contractType` | `full_time` \| `part_time` \| `intern` | [Tài liệu] chú thích cột trong `schema.prisma` |
| `payBasis` | `hourly` \| `daily` \| `shift` \| `monthly` | [Tài liệu] enum `PayBasis` |
| `rate` | `> 0`, tối đa 2 chữ số thập phân, tối đa 13 chữ số phần nguyên | [Tài liệu] `Decimal(15,2)` |
| `effectiveFrom` | `YYYY-MM-DD`, `>= employmentStartDate` | [Đề xuất] |

**Ý nghĩa `rate` theo `payBasis`:** `hourly` = tiền/giờ, `daily` = tiền/ngày công, `shift` = tiền/ca, `monthly` = tiền/tháng. Đơn vị tiền tệ = `branch.currency` (mặc định `VND`).

**Các bước xử lý** (một transaction, khóa `pg_advisory_xact_lock` theo khóa `employee-comp:{employeeId}` qua `PrismaService.withAdvisoryLock` để tránh 2 kế toán cập nhật cùng lúc):
1. Tìm hồ sơ, kiểm tra phạm vi. Hồ sơ `terminated` → `400 ERR_EMPLOYEE_NOT_ACTIVE`.
2. Lấy bản ghi lương mới nhất. `effectiveFrom` mới phải **lớn hơn hẳn** `effectiveFrom` của bản ghi đó, ngược lại → `409 ERR_CONFLICT` (bảng không có ràng buộc unique nên ứng dụng phải tự chặn chồng chéo).
3. Đóng bản ghi đang mở: `effectiveTo = effectiveFrom mới − 1 ngày`.
4. Tạo bản ghi mới với `tenantId`, `branchId = employee.branchId`, `effectiveTo = null`.
5. **Kỳ lương đã khóa** [Tài liệu — `BUSINESS_RULES.md` Mục 5.2]: nếu `effectiveFrom` rơi vào kỳ đã khóa → `403 ERR_PERIOD_LOCKED`. Kiểm tra này **chỉ thực hiện được khi Phân hệ Chấm công/Lương được triển khai** (bảng `attendance_period_locks`, `payroll_records`).

**Ví dụ dòng thời gian:**
| Bản ghi | `payBasis` | `rate` | `effectiveFrom` | `effectiveTo` |
| :--- | :--- | :--- | :--- | :--- |
| #1 (thử việc) | `monthly` | 8.000.000 | 2026-01-01 | 2026-02-28 |
| #2 (chính thức) | `monthly` | 10.000.000 | 2026-03-01 | 2026-12-31 |
| #3 (tăng lương) | `monthly` | 12.000.000 | 2027-01-01 | `null` (đang áp dụng) |

> [!IMPORTANT]
> Không có API sửa hoặc xóa bản ghi lương. Nhập sai thì tạo bản ghi mới có ngày hiệu lực sau đó.

---

### LUỒNG E7 — CẤP & QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP

Theo `AUTH_MODULE.md` (Luồng L2), hệ thống **không cho tự đăng ký**: tài khoản phải do quản trị viên tạo trước. Cấu trúc thư mục hiện tại không có phân hệ "user" riêng, nên việc cấp tài khoản thuộc Phân hệ Nhân sự [Đề xuất].

#### 7.1. Cấp tài khoản cho nhân viên chưa có
- **Endpoint:** `POST /api/v1/employees/:employeeId/account` (hoặc gửi kèm `account` trong E3).
- **Request:**
  ```json
  {
    "email": "thungan@faceshift.vn",
    "password": "TamThoi@123",
    "roles": [{ "branchId": "branch-uuid", "role": "staff" }]
  }
  ```

| Trường | Ràng buộc | Nguồn |
| :--- | :--- | :--- |
| `email` | Bắt buộc, đúng định dạng, `trim().toLowerCase()`, tối đa 255, **duy nhất toàn hệ thống** | [Tài liệu] `users.email @unique` |
| `password` | Không bắt buộc. Có → 8–128 ký tự, băm bcrypt. Không có → tài khoản **chỉ đăng nhập được bằng Google** | [Tài liệu] `password_hash` nullable; [Đề xuất] độ dài |
| `roles` | Bắt buộc, ít nhất 1 phần tử, không trùng lặp | [Tài liệu] Auth yêu cầu có ít nhất 1 role |

**Quy tắc cấp vai trò** [Đề xuất]:
| Role được cấp | Ai được cấp | `branchId` |
| :--- | :--- | :--- |
| `owner` | Chỉ `owner` | **Bắt buộc `null`** (toàn công ty) |
| `manager`, `accountant` | Chỉ `owner` | Chi nhánh đang hoạt động bất kỳ của tenant |
| `staff` | `owner`, hoặc `manager` của chính chi nhánh đó | **Phải bằng `employee.branchId`** |

**Các bước xử lý:**
1. Nhân viên đã có tài khoản → `409 ERR_CONFLICT` (`users.employee_id` là unique).
2. Hồ sơ không ở `active`/`probation` → `400 ERR_EMPLOYEE_NOT_ACTIVE`.
3. Email trùng → `409 ERR_CONFLICT`.
4. Kiểm tra từng role theo bảng trên; chi nhánh qua `TenantService.getActiveBranchOrThrow`.
5. Transaction: tạo `user` + các `user_branch_roles`.

#### 7.2. Cập nhật vai trò / đặt lại mật khẩu
- **Endpoint:** `PATCH /api/v1/employees/:employeeId/account`
- **Request:** `{ "roles": [...] }` và/hoặc `{ "password": "MatKhauMoi@123" }`.
- `roles` là **danh sách thay thế toàn bộ** (xóa role cũ, tạo role mới) theo cùng quy tắc ở 7.1. `manager` chỉ được sửa khi mọi role cũ và mới đều là `staff` tại chi nhánh của mình.
- **Sau khi đổi role hoặc mật khẩu → bắt buộc gọi `AuthService.revokeAllSessions()`** [Tài liệu — `AUTH_MODULE.md` L7], vì `branchRoles` trong Access Token là ảnh chụp tại thời điểm cấp.

> [!WARNING]
> **Không cấp được tài khoản cho Owner không có hồ sơ nhân viên** qua luồng này (tài khoản `owner@faceshift.vn` trong `seed.ts` có `employee_id = NULL`). Owner đầu tiên của mỗi công ty tạo qua seed / quy trình khởi tạo tenant.

---

### LUỒNG E8 — ĐIỀU CHUYỂN CHI NHÁNH

**Endpoint:** `PATCH /api/v1/employees/:employeeId/transfer`
**Quyền:** `@Roles(owner)`

**Lý do cần luồng này** [Tài liệu]: `TENANT_MODULE.md` Luồng T7 yêu cầu *"điều chuyển hoặc chấm dứt hợp đồng nhân sự trước"* khi đóng chi nhánh.

**Request:**
```json
{ "toBranchId": "branch-uuid-moi", "departmentId": "dept-uuid-moi", "effectiveDate": "2027-01-01" }
```

**Các bước xử lý** (một transaction) [Đề xuất]:
1. Hồ sơ phải ở `active`/`probation`/`suspended`; `toBranchId` khác chi nhánh hiện tại và đang hoạt động; `departmentId` (nếu có) phải thuộc `toBranchId`, không gửi → đặt `null`.
2. Cập nhật `employee.branchId`, `employee.departmentId`.
3. Nếu có tài khoản: chuyển các role `staff` từ chi nhánh cũ sang chi nhánh mới; role `manager`/`accountant` giữ nguyên (owner tự điều chỉnh qua E7).
4. Nếu có lương đang áp dụng: đóng bản ghi cũ (`effectiveTo = effectiveDate − 1 ngày`) và tạo bản ghi mới **cùng mức lương** với `branchId` mới, để bảng lương theo chi nhánh tách đúng giai đoạn.
5. Gọi `AuthService.revokeAllSessions()` nếu có tài khoản.

> [!NOTE]
> Hỗ trợ nhân sự liên chi nhánh **tạm thời** (mượn người) không dùng luồng này mà dùng `branch_support_requests` + `shifts.home_branch_id` của Phân hệ Ca.

---

### LUỒNG E9 — LƯU TRỮ (XÓA MỀM) HỒ SƠ

**Endpoint:** `DELETE /api/v1/employees/:employeeId`
**Quyền:** `@Roles(owner)`

**Các bước xử lý** [Đề xuất]:
1. Chỉ cho phép khi `status = terminated`, ngược lại → `400 ERR_VALIDATION` (*"Chỉ lưu trữ được hồ sơ đã nghỉ việc"*).
2. Cập nhật `employee.deletedAt = nowUtc()`; nếu có tài khoản thì cập nhật `user.deletedAt` và gọi `revokeAllSessions`.
3. Hồ sơ đã lưu trữ không hiện ở E1/E2 nhưng **vẫn giữ nguyên** dữ liệu chấm công, lương, ca làm (đúng `TECH_RULES.md` Mục 4.2).
4. Mã nhân viên của hồ sơ đã lưu trữ **không dùng lại được** (ràng buộc unique của DB).

---

### LUỒNG E10 — API NỘI BỘ CHO CÁC PHÂN HỆ KHÁC

`EmployeeModule` export `EmployeeService` với các hàm:

| Hàm | Phân hệ sẽ gọi | Mục đích |
| :--- | :--- | :--- |
| `getActiveEmployeeOrThrow(tenantId, employeeId)` | `biometric`, `shift`, `attendance`, `leave` | Hồ sơ tồn tại, `deletedAt = null`, `status IN (active, probation)`; ngược lại `400 ERR_EMPLOYEE_NOT_ACTIVE` [Tài liệu — `BUSINESS_RULES.md` Mục 2.4] |
| `getEmployeeOrThrow(tenantId, employeeId)` | `attendance`, `payroll` | Đọc hồ sơ bất kể trạng thái (dùng cho lịch sử, tính lương tháng cuối) |
| `listActiveEmployeesByBranch(tenantId, branchId)` | `shift` (xếp ca tự động) | Danh sách nhân viên `active`/`probation` của chi nhánh |
| `getCompensationAt(tenantId, employeeId, date)` | `payroll` | Bản ghi lương có hiệu lực tại một ngày |
| `assertEmployeeInBranchScope(user, employee)` | `leave`, `attendance` | Dùng chung quy tắc phạm vi chi nhánh của Mục 2.2 |

---

## 4. ÁNH XẠ VÀO CẤU TRÚC 6 FILE (`backend/src/modules/employee/`)

Giữ nguyên 6 file đã dựng, **không thêm file mới**:

| File | Nội dung |
| :--- | :--- |
| `dto/create-employee.dto.ts` | `CreateEmployeeDto`, `EmployeeAccountDto` (dùng cho E3 và E7.1), `UpdateEmployeeAccountDto` (E7.2), `UpdateEmployeeDto` (E4), `ChangeEmployeeStatusDto` (E5), `TransferEmployeeDto` (E8) |
| `dto/update-compensation.dto.ts` | `UpdateCompensationDto` (E6) |
| `dto/filter-employee.dto.ts` | `FilterEmployeeDto extends PaginationDto` (E1) |
| `employee.controller.ts` | 10 route của E1–E9 dưới `/api/v1/employees` |
| `employee.service.ts` | Toàn bộ nghiệp vụ E1–E10 và kiểm tra phạm vi chi nhánh |
| `employee.module.ts` | Import `TenantModule`, `AuthModule`; export `EmployeeService` |

> [!NOTE]
> File `create-employee.dto.ts` sẽ chứa nhiều class. Nếu bạn muốn mỗi DTO một file riêng thì cần thêm file mới — hiện tài liệu chọn giữ nguyên cấu trúc.

---

## 5. TÍCH HỢP VỚI CÁC PHÂN HỆ KHÁC

### 5.1. Phụ thuộc đã có (dùng được ngay)
| Phân hệ | Hàm | Dùng ở luồng |
| :--- | :--- | :--- |
| `tenant` | `getActiveBranchOrThrow`, `assertDepartmentInBranch` | E1, E3, E4, E7, E8 |
| `auth` | `revokeAllSessions` | E5, E7.2, E8, E9 |
| `core` | `PrismaService.withAdvisoryLock` | E6 |
| `common` | `hashPassword` (`hash.util.ts`), `nowUtc`, `toBranchTime` (`date-time.util.ts`) | E3, E5, E6, E7 |

### 5.2. Tích hợp phải chờ các phân hệ sau
| Việc | Phân hệ phụ trách | Vấn đề |
| :--- | :--- | :--- |
| Xóa mẫu khuôn mặt khi nghỉ việc (E5) | `biometric` | `biometric` sẽ import `employee` (E10). Nếu `employee` gọi ngược `biometric` → **phụ thuộc vòng**, vi phạm `TECH_RULES.md` Mục 2.2. Tài liệu đó yêu cầu dùng Event hoặc BullMQ, nhưng dự án **chưa cài `@nestjs/event-emitter`** và 4 queue hiện có (`attendance-summary`, `auto-schedule`, `payroll`, `notification`) không có queue nào cho việc này |
| Hủy ca tương lai khi nghỉ việc (E5) | `shift` | Cùng vấn đề phụ thuộc vòng như trên |
| Chặn sửa lương trong kỳ đã khóa (E6) | `attendance` / `payroll` | Chưa có bảng khóa kỳ được triển khai |
| Ghi `audit_logs` cho thay đổi lương, trạng thái, vai trò | `audit` | Phân hệ Audit chưa triển khai |
| Tạo số dư phép năm khi tạo nhân viên | `leave` | Bảng `employee_leave_balances` thuộc Phân hệ Nghỉ phép |

---

## 6. ĐỐI CHIẾU VỚI DATABASE (`schema.prisma` + migrations)

### 6.1. Các điểm đã khớp
| Hạng mục | Kết quả |
| :--- | :--- |
| Cột sử dụng | Mọi trường trong E1–E9 đều có trong `employees`, `employee_compensation_history`, `users`, `user_branch_roles` |
| Mặc định | `employees.status = 'probation'`, `users.auth_version = 1` khớp migration |
| Độ dài | `employee_code` 50, `full_name` 255, `gender` 10, `employees.phone` 20, `users.email` 255, `contract_type` 50 |
| Unique | `employees (tenant_id, employee_code)`, `users.email`, `users.employee_id`, `users.google_subject` |
| Khóa ngoại | `employees.branch_id` RESTRICT, `employees.department_id` SET NULL, `employee_compensation_history.employee_id` RESTRICT, `users.employee_id` SET NULL, `user_branch_roles.user_id` CASCADE |
| Cột `google_subject` | Đã có sau migration `20261127094100_add_google_subject_to_users` |

### 6.2. Các điểm DB không tự đảm bảo — ứng dụng phải tự chặn
1. **Mã nhân viên của hồ sơ đã lưu trữ vẫn chiếm mã**: unique `(tenant_id, employee_code)` không loại trừ `deleted_at` (E3, E4, E9).
2. **Chồng chéo lương**: `employee_compensation_history` chỉ có index `(employee_id, effective_from)`, **không có unique**, nên ứng dụng phải tự chặn 2 bản ghi trùng/chồng ngày (E6).
3. **Trùng role `owner`**: unique `(user_id, branch_id, role)` **không chặn được** 2 dòng `owner` với `branch_id = NULL`, vì PostgreSQL coi các giá trị `NULL` là khác nhau trong unique index. Ứng dụng phải tự kiểm tra (E7). `seed.ts` hiện đã tự kiểm tra trước khi tạo.
4. **`employee_compensation_history` không có khóa ngoại tới `tenants` và `branches`** (chỉ có tới `employees`): giá trị `tenant_id`, `branch_id` phải do ứng dụng gán đúng.
5. **`gender`, `contract_type` là chuỗi tự do**: DB không có enum/CHECK, việc giới hạn giá trị nằm ở DTO.
6. **Không có cột** lý do đổi trạng thái, lý do điều chuyển, hay cờ "bắt buộc đổi mật khẩu lần đầu".

---

## 7. CÁC ĐIỂM CẦN BẠN QUYẾT ĐỊNH

| # | Vấn đề | Đề xuất trong tài liệu |
| :--- | :--- | :--- |
| **1** | **8 endpoint chưa có trong `API_CONTRACT.md`** (E2, E4, E5, E6 ×2, E7 ×2, E8, E9) | Bổ sung vào contract Mục 6 sau khi duyệt |
| **2** | **Ai được xem lương** | `owner`, `accountant`, và chính nhân viên; `manager` **không** xem được |
| **3** | **Cấp tài khoản thuộc Phân hệ Nhân sự** (không có phân hệ "user" riêng) | Đặt ở E3 (kèm theo) và E7 |
| **4** | **Nghỉ việc và xóa mềm là 2 bước khác nhau** | `TECH_RULES.md` Mục 4.2 ghi *"Nhân viên nghỉ việc ➔ cập nhật `deleted_at`"*. Tài liệu đề xuất tách: nghỉ việc = `status: terminated` (vẫn hiện để tính lương tháng cuối), lưu trữ = `deleted_at` (E9). Cần bạn chọn giữ cách tách này hay gộp làm một |
| **5** | **Tuyển lại nhân viên đã nghỉ** | `terminated` là trạng thái cuối; tuyển lại thì tạo hồ sơ mới với **mã nhân viên mới** (mã cũ không dùng lại được) |
| **6** | **Xóa mẫu mặt / hủy ca khi nghỉ việc** cần cơ chế Event hoặc thêm queue BullMQ | Quyết định khi làm Phân hệ Sinh trắc học; ở Phân hệ 3 chỉ đổi trạng thái và thu hồi phiên |
| **7** | **Điều chuyển tự tạo bản ghi lương mới ở chi nhánh mới** (E8 bước 4) | Có, cùng mức lương |
| **8** | **Tiền lương trả về dạng chuỗi hay số** | Đề xuất trả **chuỗi** (ví dụ `"12000000.00"`) để tránh sai số dấu phẩy động với tiền tệ; khác với `faceMatchThreshold` ở Phân hệ 2 đang trả số |
| **9** | **Giới hạn giá trị** `gender` (`male`/`female`/`other`), định dạng `employeeCode`/`phone`, độ dài mật khẩu 8–128, có kiểm tra tuổi tối thiểu theo `dob` hay không | Cần bạn xác nhận |
| **10** | **Vi phạm ranh giới module đang có ở Phân hệ 2**: `TenantService.deleteBranch` (Luồng T7) đang đếm `prisma.employee` và `prisma.kiosk` trực tiếp. Nếu đổi sang gọi `EmployeeService` thì `tenant` ↔ `employee` sẽ **phụ thuộc vòng** (vì `employee` cũng import `tenant`) | Giữ nguyên như ngoại lệ có ghi chú, hoặc chuyển kiểm tra "còn nhân viên" sang một hàm đọc dùng chung — cần bạn chọn |
| **11** | **`RolesGuard` coi mọi dòng `owner` là toàn quyền** kể cả khi `branch_id` khác `NULL` (đã nêu ở `TENANT_MODULE.md` 4.3 #8) | E7 bắt buộc `owner` có `branch_id = NULL`, nên vấn đề không phát sinh từ dữ liệu tạo qua API |
