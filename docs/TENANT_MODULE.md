# ĐẶC TẢ PHÂN HỆ 2: TỔ CHỨC, CHI NHÁNH & PHÒNG BAN (TENANT & BRANCH MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/tenant/` ⟷ WEB ADMIN & WEB PORTAL (REACTJS)

> [!IMPORTANT]
> Tài liệu này đặc tả toàn bộ quy tắc nghiệp vụ, phân quyền, ràng buộc dữ liệu và các luồng xử lý của **Phân hệ 2 (`tenant/`)**, được xây dựng dựa trên `API_CONTRACT.md`, `BUSINESS_RULES.md` (Mục 1, 2.3), `TECH_RULES.md` (Mục 2, 3, 4, 5) và đối chiếu trực tiếp với `backend/prisma/schema.prisma` (các model `Tenant`, `TenantSettings`, `Branch`, `Department`).

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã luồng | Tên luồng nghiệp vụ | Endpoint / Phạm vi | Controller / Thành phần | Quyền tối thiểu |
| :--- | :--- | :--- | :--- | :--- |
| **T1** | Xem thông tin Công ty & Cấu hình AI | `GET /api/v1/tenants/settings` | `TenantController` | Đã đăng nhập (Mọi role) |
| **T2** | Cập nhật Cấu hình AI & Hệ thống của Công ty | `PATCH /api/v1/tenants/settings` | `TenantController` | `owner` |
| **T3** | Lấy danh sách Chi nhánh (kèm lọc & phân trang) | `GET /api/v1/branches` | `BranchController` | Đã đăng nhập (Mọi role) |
| **T4** | Xem chi tiết một Chi nhánh | `GET /api/v1/branches/:branchId` | `BranchController` | Đã đăng nhập (Mọi role) |
| **T5** | Tạo Chi nhánh mới | `POST /api/v1/branches` | `BranchController` | `owner` |
| **T6** | Cập nhật thông tin & Giờ chốt lịch Chi nhánh | `PATCH /api/v1/branches/:branchId` | `BranchController` | `owner`, `manager` (đúng chi nhánh) |
| **T7** | Đóng cửa / Xóa mềm Chi nhánh (Soft Delete) | `DELETE /api/v1/branches/:branchId` | `BranchController` | `owner` |
| **T8** | Quản lý Phòng ban trực thuộc Chi nhánh | `GET`, `POST`, `PATCH`, `DELETE /api/v1/branches/:branchId/departments...` | `BranchController` | Xem: Mọi role; Tạo/Sửa/Xóa: `owner`, `manager` |
| **T9** | Cung cấp dữ liệu Tổ chức & Hook Bảo vệ Ranh giới cho Phân hệ khác | *(Hàm nội bộ trong `TenantService`)* | `TenantService` (Exported) | Nội bộ Backend |
| **T10** | Quản lý Lịch Nghỉ lễ & Hệ số Lương Ngày lễ (`Holiday`) | `GET`, `POST`, `PATCH`, `DELETE /api/v1/tenants/holidays...` | `TenantController` | Xem: Mọi role; Tạo/Sửa/Xóa: `owner` |

---

## 1. KIẾN TRÚC DỮ LIỆU & NGUYÊN TẮC CỐT LÕI

### 1.1. Mô hình Phân cấp Đa khách thuê (`BUSINESS_RULES.md` Mục 1.1)

```mermaid
erDiagram
    TENANT ||--o| TENANT_SETTINGS : "có 1 bộ cấu hình"
    TENANT ||--o{ BRANCH : "sở hữu nhiều chi nhánh"
    BRANCH ||--o{ DEPARTMENT : "chia thành nhiều phòng ban"

    TENANT {
        uuid id PK
        string name
        string code UK
        string status "VarChar(20), mặc định active (DB không có enum/CHECK)"
    }
    TENANT_SETTINGS {
        uuid id PK
        uuid tenant_id FK,UK
        decimal face_match_threshold "Mặc định 0.85"
        int max_face_retries "Mặc định 3"
        int auto_clockout_hours "Mặc định 12"
    }
    BRANCH {
        uuid id PK
        uuid tenant_id FK
        string name
        string code "Unique theo tenant_id"
        string timezone "Mặc định Asia/Ho_Chi_Minh"
        string currency "Mặc định VND"
        json weekly_off_days "Mặc định [0, 6]"
        jsonb coordinates "{ latitude, longitude }"
        int availability_cutoff_day "0..6 (Mặc định 6 - Thứ 7)"
        string availability_cutoff_time "HH:mm (Mặc định 18:00)"
        timestamptz deleted_at "Soft Delete"
    }
    DEPARTMENT {
        uuid id PK
        uuid tenant_id FK
        uuid branch_id FK
        string name
        string code "Unique theo branch_id"
    }
```

### 1.2. Các Nguyên tắc Kiến trúc Bắt buộc (`TECH_RULES.md`)
1. **Cô lập Tenant tuyệt đối (`TECH_RULES.md` Mục 3.1):**
   - **CẤM** nhận `tenantId` từ Body, Query hay Params của Client.
   - Mọi Controller bắt buộc lấy `tenantId` thông qua decorator `@CurrentTenant()` (trích xuất từ Access Token đã xác thực).
   - Mọi truy vấn Prisma trên `Tenant`, `TenantSettings`, `Branch`, `Department` bắt buộc có điều kiện `tenantId`.
2. **Xóa mềm Chi nhánh (`TECH_RULES.md` Mục 4.2):**
   - Bảng `branches` có cột `deleted_at`. Khi đóng cửa chi nhánh, hệ thống chỉ cập nhật `deletedAt = nowUtc()`, **tuyệt đối không dùng lệnh `DELETE` vật lý** để bảo toàn lịch sử chấm công, ca làm và bảng lương.
   - Mọi truy vấn đọc `Branch` mặc định bắt buộc có `deletedAt: null`.
3. **Phân tách Đọc / Ghi — CQS (`TECH_RULES.md` Mục 2.3):**
   - Các luồng Đọc (**T1, T3, T4, T8-GET, T9**) không được tự ý sửa dữ liệu trong Database (nếu công ty mới chưa có bản ghi `tenant_settings`, hàm đọc trả về bộ giá trị mặc định chuẩn mà không ghi ngầm vào DB).
   - Các luồng Ghi (**T2, T5, T6, T7, T8-POST**) thực hiện kiểm tra ràng buộc chặt chẽ trước khi ghi.
4. **Ranh giới Module nghiêm ngặt (`TECH_RULES.md` Mục 2.1):**
   - Các phân hệ khác (`employee`, `biometric`, `shift`, `attendance`, `payroll`) **không được gọi trực tiếp** `prisma.tenantSettings`, `prisma.branch` hay `prisma.department`.
   - `TenantModule` bắt buộc **export `TenantService`** để các phân hệ sau import `TenantModule` và gọi qua các hàm chuẩn của `TenantService` (Luồng **T9**).
5. **Phân quyền theo Chi nhánh (`TECH_RULES.md` Mục 3.3 & `RolesGuard`):**
   - `BranchRole.owner`: Có toàn quyền trên mọi chi nhánh của công ty.
   - `BranchRole.manager`: Chỉ được phép chỉnh sửa chi nhánh hoặc thêm phòng ban tại đúng `branchId` mà mình được gán quyền (`RolesGuard` tự động đối chiếu `:branchId` trên URL / Body với `user.branchRoles`).

---

## 2. CHI TIẾT TỪNG LUỒNG NGHIỆP VỤ

### LUỒNG T1 — XEM THÔNG TIN CÔNG TY & CẤU HÌNH HỆ THỐNG / AI

**Endpoint:** `GET /api/v1/tenants/settings` *(Đã định nghĩa trong `API_CONTRACT.md` Mục 6)*
- **Quyền truy cập:** Mọi tài khoản đã đăng nhập thuộc Tenant.
- **Đầu vào:** Lấy `tenantId` từ `@CurrentTenant()`.

**Các bước xử lý:**
1. Truy vấn `Tenant` theo `id = tenantId` kèm quan hệ `settings` (`TenantSettings`).
2. Nếu không tìm thấy `Tenant` ➔ ném lỗi `404 ERR_TENANT_NOT_FOUND`.
3. Nếu `tenant.settings` chưa có bản ghi trong DB, trả về bộ thông số mặc định (`faceMatchThreshold: 0.85`, `maxFaceRetries: 3`, `autoClockoutHours: 12` — khớp `DEFAULT` của bảng `tenant_settings` trong migration; hằng số `DEFAULT_FACE_MATCH_THRESHOLD`, `DEFAULT_MAX_FACE_RETRIES` đã có trong `system.constant.ts`, riêng `autoClockoutHours` cần thêm hằng số) và `updatedAt: null`, không ghi DB (đúng chuẩn CQS).
4. **Lưu ý kiểu dữ liệu:** cột `face_match_threshold` là `DECIMAL(3,2)` nên Prisma trả về đối tượng `Decimal` (JSON hóa thành chuỗi `"0.85"`). Service bắt buộc chuyển sang `number` trước khi trả về để đúng như ví dụ Response bên dưới.

**Response thành công (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Thao tác thành công",
  "data": {
    "tenant": {
      "id": "tenant-uuid",
      "name": "Công ty Cổ phần Thời trang ABC",
      "code": "ABC_CORP",
      "status": "active"
    },
    "settings": {
      "faceMatchThreshold": 0.85,
      "maxFaceRetries": 3,
      "autoClockoutHours": 12,
      "updatedAt": "2026-11-20T02:00:00.000Z"
    }
  }
}
```

---

### LUỒNG T2 — CẬP NHẬT CẤU HÌNH ĐỘNG CỦA CÔNG TY (AI & CHẤM CÔNG)

**Endpoint:** `PATCH /api/v1/tenants/settings`
- **Quyền truy cập:** `@Roles(BranchRole.owner)` (Chỉ Chủ doanh nghiệp / Quản trị viên tối cao).
- **Request Body (`UpdateSettingsDto` — `dto/update-settings.dto.ts`):**

```json
{
  "faceMatchThreshold": 0.88,
  "maxFaceRetries": 3,
  "autoClockoutHours": 12
}
```

**Ràng buộc dữ liệu (`class-validator`):**
| Trường | Kiểu | Bắt buộc | Ràng buộc hợp lệ | Ý nghĩa nghiệp vụ |
| :--- | :--- | :--- | :--- | :--- |
| `faceMatchThreshold` | `number` | Tùy chọn | `0.50 <= giá trị <= 0.99` | Ngưỡng độ tương đồng Cosine `pgvector` tối thiểu để nhận diện mặt (`BUSINESS_RULES.md` Mục 1.2) |
| `maxFaceRetries` | `number` | Tùy chọn | Số nguyên `1 <= giá trị <= 10` | Số lần quẹt mặt sai liên tiếp trước khi chuyển sang PIN/QR dự phòng |
| `autoClockoutHours` | `number` | Tùy chọn | Số nguyên `1 <= giá trị <= 24` | Số giờ tối đa trước khi hệ thống tự động đóng ca nếu quên check-out |

**Các bước xử lý:**
1. Kiểm tra `Tenant` tồn tại theo `tenantId`.
2. Sử dụng `prisma.tenantSettings.upsert` theo `tenantId`:
   - Nếu đã có: cập nhật các trường được gửi lên.
   - Nếu chưa có: tạo mới bản ghi với các trường gửi lên kết hợp giá trị mặc định.
3. Trả về dữ liệu giống cấu trúc của Luồng **T1**.

---

### LUỒNG T3 — LẤY DANH SÁCH CHI NHÁNH

**Endpoint:** `GET /api/v1/branches` *(Đã định nghĩa trong `API_CONTRACT.md` Mục 6)*
- **Quyền truy cập:** Mọi tài khoản đã đăng nhập.
- **Query Params (`PaginationDto`):** `page` (mặc định `1`), `limit` (mặc định `20`, tối đa `100`), `search` (tìm theo `name`, `code`, `address`).

**Các bước xử lý:**
1. Lọc bắt buộc: `tenantId = currentTenantId` và `deletedAt = null`.
2. Nếu có `search`: lọc `OR` không phân biệt hoa thường (`mode: 'insensitive'`) trên `name`, `code`, `address`.
3. Đếm tổng số bản ghi (`count`) và lấy danh sách (`findMany`) sắp xếp theo `createdAt ASC`, kèm số lượng phòng ban (`_count.departments`) hoặc danh sách phòng ban rút gọn.
4. Trả về `PaginatedResult` để `TransformInterceptor` tự động đóng gói kèm `meta` (`page`, `limit`, `total`, `totalPages`, `hasNextPage`).

---

### LUỒNG T4 — XEM CHI TIẾT MỘT CHI NHÁNH

**Endpoint:** `GET /api/v1/branches/:branchId`
- **Quyền truy cập:** Mọi tài khoản đã đăng nhập thuộc Tenant.

**Các bước xử lý:**
1. Tìm `Branch` theo `{ id: branchId, tenantId: currentTenantId, deletedAt: null }` kèm danh sách `departments`.
2. Nếu không tìm thấy (hoặc `branchId` thuộc công ty khác, hoặc đã bị xóa mềm) ➔ trả `404 ERR_NOT_FOUND` (*"Không tìm thấy chi nhánh"*).

---

### LUỒNG T5 — TẠO CHI NHÁNH MỚI

**Endpoint:** `POST /api/v1/branches`
- **Quyền truy cập:** `@Roles(BranchRole.owner)`
- **Request Body (`CreateBranchDto` — `dto/create-branch.dto.ts`):**

```json
{
  "name": "Chi nhánh Quận 1",
  "code": "CN_Q1",
  "address": "123 Nguyễn Huệ, Quận 1, TP.HCM",
  "timezone": "Asia/Ho_Chi_Minh",
  "currency": "VND",
  "weeklyOffDays": [0, 6],
  "coordinates": {
    "latitude": 10.7769,
    "longitude": 106.7009
  },
  "availabilityCutoffDay": 6,
  "availabilityCutoffTime": "18:00"
}
```

**Ràng buộc dữ liệu (`CreateBranchDto`):**
| Trường | Kiểu | Bắt buộc | Ràng buộc hợp lệ | Mặc định |
| :--- | :--- | :--- | :--- | :--- |
| `name` | `string` | **Có** | 1–255 ký tự, `trim()` | — |
| `code` | `string` | **Có** | 1–50 ký tự, `trim().toUpperCase()`, chỉ gồm chữ/số/gạch dưới/gạch ngang | — |
| `address` | `string` | Tùy chọn | Tối đa 500 ký tự | `null` |
| `timezone` | `string` | Tùy chọn | Múi giờ IANA hợp lệ (kiểm tra bằng `Intl.DateTimeFormat`) | `"Asia/Ho_Chi_Minh"` |
| `currency` | `string` | Tùy chọn | 3–10 ký tự (ví dụ `"VND"`, `"USD"`) | `"VND"` |
| `weeklyOffDays` | `number[]` | Tùy chọn | Mảng các số nguyên `0..6` (`0` = Chủ nhật .. `6` = Thứ 7), không trùng nhau | `[0, 6]` |
| `coordinates` | `object` | Tùy chọn | `{ latitude: -90..90, longitude: -180..180 }` | `null` |
| `availabilityCutoffDay` | `number` | Tùy chọn | Số nguyên `0..6` (ngày chốt nộp lịch rảnh trong tuần) | `6` (Thứ 7) |
| `availabilityCutoffTime` | `string` | Tùy chọn | Định dạng `HH:mm` (`00:00` – `23:59`) | `"18:00"` |

**Các bước xử lý:**
1. Kiểm tra mã `code` đã tồn tại trong cùng `tenantId` chưa — **tính cả chi nhánh đã xóa mềm**, vì ràng buộc DB `@@unique([tenantId, code])` không loại trừ `deleted_at`:
   - Nếu trùng với chi nhánh đang hoạt động ➔ trả `409 ERR_CONFLICT` (*"Mã chi nhánh đã tồn tại trong hệ thống"*).
   - Nếu trùng với chi nhánh đã đóng cửa ➔ trả `409 ERR_CONFLICT` (*"Mã chi nhánh thuộc về một chi nhánh đã đóng cửa, vui lòng chọn mã khác"*).
   - Trường hợp 2 request tạo cùng lúc: lỗi `P2002` từ DB sẽ được `PrismaExceptionFilter` chuyển thành `409`.
2. Kiểm tra tính hợp lệ của `timezone` (đảm bảo khi tính công/ca theo `TECH_RULES.md` Mục 5.4 không bị lỗi múi giờ).
3. Tạo bản ghi `Branch` gắn `tenantId = currentTenantId`.
4. Trả về `201 Created` kèm thông tin chi nhánh vừa tạo.

---

### LUỒNG T6 — CẬP NHẬT THÔNG TIN & GIỜ CHỐT LỊCH CHI NHÁNH

**Endpoint:** `PATCH /api/v1/branches/:branchId`
- **Quyền truy cập:** `@Roles(BranchRole.owner, BranchRole.manager)`
  - Nếu là `owner`: sửa được mọi chi nhánh trong công ty.
  - Nếu là `manager`: `RolesGuard` tự động kiểm tra `:branchId` trên URL có nằm trong `user.branchRoles` hay không. Nếu quản lý chi nhánh A mà cố sửa chi nhánh B ➔ bị chặn ngay với `403 ERR_FORBIDDEN_ROLE`.
- **Request Body:** Cho phép cập nhật một phần (Partial) các trường của `CreateBranchDto` (tận dụng cùng class validation với các trường tùy chọn).

**Các bước xử lý:**
1. Tìm chi nhánh theo `{ id: branchId, tenantId: currentTenantId, deletedAt: null }`. Không thấy ➔ `404 ERR_NOT_FOUND`.
2. Nếu có đổi `code` mới khác `code` hiện tại: kiểm tra không trùng với chi nhánh khác trong cùng `tenantId` (`409 ERR_CONFLICT`).
3. Cập nhật và trả về thông tin chi nhánh mới nhất.

---

### LUỒNG T7 — ĐÓNG CỬA / XÓA MỀM CHI NHÁNH (SOFT DELETE)

**Endpoint:** `DELETE /api/v1/branches/:branchId`
- **Quyền truy cập:** `@Roles(BranchRole.owner)`

**Các bước xử lý (`TECH_RULES.md` Mục 4.2):**
1. Tìm chi nhánh theo `{ id: branchId, tenantId: currentTenantId, deletedAt: null }`. Không thấy ➔ `404 ERR_NOT_FOUND`.
2. Kiểm tra an toàn nghiệp vụ: Nếu chi nhánh vẫn đang có nhân viên đang làm việc (`employees` có `status IN ('active', 'probation')` và `deletedAt: null`), từ chối xóa mềm và trả lỗi `400 ERR_VALIDATION` (*"Không thể đóng chi nhánh khi vẫn còn nhân sự đang hoạt động. Vui lòng điều chuyển hoặc chấm dứt hợp đồng nhân sự trước."*).
3. Cập nhật `deletedAt = nowUtc()`.
4. Trả về `200 OK`.

---

### LUỒNG T8 — QUẢN LÝ PHÒNG BAN TRỰC THUỘC CHI NHÁNH

Theo mô hình phân cấp `Tenant ➔ Branch ➔ Department` (`schema.prisma` dòng 230–245), mỗi Phòng ban bắt buộc thuộc về một Chi nhánh cụ thể (`branch_id`) và mã phòng ban là duy nhất trong chi nhánh đó (`@@unique([branchId, code])`).

#### 8.1. Tạo Phòng ban mới
- **Endpoint:** `POST /api/v1/branches/:branchId/departments`
- **Quyền truy cập:** `@Roles(BranchRole.owner, BranchRole.manager)` (kiểm tra quyền theo `:branchId`).
- **Request Body (`CreateDepartmentDto` — `dto/create-department.dto.ts`):**
  ```json
  {
    "name": "Bộ phận Thu ngân",
    "code": "CASHIER"
  }
  ```
- **Các bước xử lý:**
  1. Kiểm tra `Branch` (`branchId`) tồn tại, thuộc `currentTenantId` và `deletedAt === null`. Không thấy ➔ `404 ERR_NOT_FOUND`.
  2. Kiểm tra `(branchId, code)` đã tồn tại chưa. Nếu trùng ➔ `409 ERR_CONFLICT` (*"Mã phòng ban đã tồn tại trong chi nhánh này"*).
  3. Tạo bản ghi `Department` với `{ tenantId: currentTenantId, branchId, name, code }`.

#### 8.2. Lấy danh sách Phòng ban của một Chi nhánh
- **Endpoint:** `GET /api/v1/branches/:branchId/departments`
- **Quyền truy cập:** Mọi tài khoản đã đăng nhập thuộc Tenant.
- **Các bước xử lý:**
  1. Kiểm tra `Branch` thuộc `currentTenantId` và `deletedAt === null`.
  2. Trả về danh sách `Department` của chi nhánh đó, sắp xếp theo `createdAt ASC`.

#### 8.3. Cập nhật & Xóa Phòng ban
- **`PATCH /api/v1/branches/:branchId/departments/:departmentId`** (`@Roles(BranchRole.owner, BranchRole.manager)`):
  - Cho phép đổi `name` và/hoặc `code` (kiểm tra không trùng mã trong cùng `branchId` ➔ `409 ERR_CONFLICT`), ghi vết kiểm toán `UPDATE` trên `departments`.
- **`DELETE /api/v1/branches/:branchId/departments/:departmentId`** (`@Roles(BranchRole.owner, BranchRole.manager)`):
  - Kiểm tra qua Guard Hook của `EmployeeService` (không gọi trực tiếp `prisma.employee`): nếu phòng ban vẫn đang có nhân sự chưa xóa mềm trực thuộc ➔ chặn `400 ERR_VALIDATION`.
  - Xóa bản ghi `Department` và ghi vết kiểm toán `DELETE` trên `departments`.

---

### LUỒNG T10 — QUẢN LÝ LỊCH NGHỈ LỄ & HỆ SỐ LƯƠNG NGÀY LỄ (`Holiday`)

- **`GET /api/v1/tenants/holidays`** (Mọi tài khoản đã đăng nhập):
  - Lọc tùy chọn theo `year` (`2000..2100`) và `branchId` (trả về ngày lễ toàn công ty `branchId = null` cộng với ngày lễ riêng của chi nhánh nếu truyền `branchId`).
- **`POST /api/v1/tenants/holidays`** (`@Roles(BranchRole.owner)`):
  - Tạo ngày nghỉ lễ mới (`name`, `startDate`, `endDate` định dạng `YYYY-MM-DD`, `branchId?`, `isPaid = true`, `multiplierRate = 3.00` — mặc định 300% theo Bộ luật Lao động).
  - Ràng buộc `endDate >= startDate`; nếu truyền `branchId` phải là chi nhánh đang hoạt động thuộc Tenant; chặn tạo lùi vào kỳ lương đã chốt khóa `locked`. Ghi kiểm toán `CREATE` trên `holidays`.
- **`PATCH /api/v1/tenants/holidays/:holidayId`** & **`DELETE /api/v1/tenants/holidays/:holidayId`** (`@Roles(BranchRole.owner)`):
  - Chỉ cho phép sửa/xóa ngày lễ thuộc `tenantId` hiện tại (chặn sửa ngày lễ hệ thống `tenantId = null` hoặc ngày lễ nằm trong kỳ lương đã khóa `locked`). Ghi kiểm toán `UPDATE` / `DELETE` trên `holidays`.

---

### LUỒNG T9 — GIAO TIẾP NỘI BỘ VỚI CÁC PHÂN HỆ KHÁC (MODULE BOUNDARY API)

Để tuân thủ quy tắc **"Module A không được gọi trực tiếp Prisma Model của Module B"** (`TECH_RULES.md` Mục 2.1), `TenantService` sẽ cung cấp và export các hàm nội bộ sau cho các phân hệ tiếp theo:

| Phương thức trong `TenantService` | Phân hệ sẽ gọi | Mục đích |
| :--- | :--- | :--- |
| `getSettings(tenantId)` | `biometric`, `attendance` | Lấy `faceMatchThreshold` (`0.85`), `maxFaceRetries` (`3`), `autoClockoutHours` (`12`) |
| `getActiveBranchOrThrow(tenantId, branchId)` | `employee`, `biometric`, `shift`, `attendance`, `payroll` | Kiểm tra chi nhánh tồn tại, chưa bị xóa mềm, và lấy `timezone`, `weeklyOffDays`, `availabilityCutoffDay`, `availabilityCutoffTime` |
| `assertDepartmentInBranch(tenantId, branchId, departmentId)` | `employee` | Khi tạo/chuyển nhân viên, đảm bảo `departmentId` thực sự thuộc về `branchId` và `tenantId` đó |

---

## 3. ÁNH XẠ VÀO CẤU TRÚC 7 FILE CỦA PHÂN HỆ (`backend/src/modules/tenant/`)

Không phát sinh thêm bất kỳ file mới nào, giữ nguyên 100% cấu trúc 7 file đã dựng:

| File | Trách nhiệm cụ thể |
| :--- | :--- |
| [`dto/update-settings.dto.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/dto/update-settings.dto.ts) | `UpdateSettingsDto` (`faceMatchThreshold`, `maxFaceRetries`, `autoClockoutHours`) |
| [`dto/create-branch.dto.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/dto/create-branch.dto.ts) | `CreateBranchDto`, `UpdateBranchDto`, `BranchCoordinatesDto` (`name`, `code`, `address`, `timezone`, `currency`, `weeklyOffDays`, `coordinates`, `availabilityCutoffDay`, `availabilityCutoffTime`) |
| [`dto/create-department.dto.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/dto/create-department.dto.ts) | `CreateDepartmentDto` (`name`, `code`, tùy chọn `branchId` nếu truyền trong body) |
| [`tenant.controller.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/tenant.controller.ts) | Quản lý cấp Công ty (`/api/v1/tenants`): Luồng **T1** (`GET /tenants/settings`), Luồng **T2** (`PATCH /tenants/settings`) |
| [`branch.controller.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/branch.controller.ts) | Quản lý cấp Chi nhánh & Phòng ban (`/api/v1/branches`): Luồng **T3, T4, T5, T6, T7, T8** |
| [`tenant.service.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/tenant.service.ts) | Cài đặt toàn bộ logic nghiệp vụ **T1–T9**, kiểm tra múi giờ, cô lập `tenantId` và xóa mềm |
| [`tenant.module.ts`](file:///D:/face-shift-system/backend/src/modules/tenant/tenant.module.ts) | Khai báo `TenantController`, `BranchController`, `TenantService` và **export `TenantService`** |

---

## 4. KẾT QUẢ ĐỐI CHIẾU VỚI DATABASE (`schema.prisma` + `migration.sql`)

### 4.1. Các điểm ĐÃ KHỚP
| Hạng mục | Kết quả đối chiếu |
| :--- | :--- |
| Bảng & cột sử dụng | `tenants`, `tenant_settings`, `branches`, `departments` đều có đủ mọi cột mà các luồng T1–T8 đọc/ghi |
| Mặc định `tenant_settings` | `0.85` / `3` / `12` khớp `DEFAULT` trong migration |
| Mặc định `branches` | `timezone = 'Asia/Ho_Chi_Minh'`, `currency = 'VND'`, `weekly_off_days = [0, 6]`, `availability_cutoff_day = 6`, `availability_cutoff_time = '18:00'` khớp migration |
| Độ dài trường | `name` 255, `code` 50, `address` 500, `timezone` 50, `currency` 10, `cutoff_time` 5 ký tự (`HH:mm`) khớp ràng buộc DTO ở Mục T5 |
| Unique | `branches (tenant_id, code)`, `departments (branch_id, code)`, `tenant_settings.tenant_id` khớp các luồng T5, T8, T2 (`upsert`) |
| Soft delete | Chỉ `branches` có `deleted_at`; `departments` và `tenants`/`tenant_settings` **không có** — tài liệu chỉ soft-delete chi nhánh, không soft-delete phòng ban ✔ |
| Quan hệ | `Branch → departments`, `Branch → employees` (dùng cho kiểm tra ở T7), `Employee.departmentId → Department` (dùng ở T9) đều tồn tại |
| Vai trò | `BranchRole` = `owner`, `manager`, `accountant`, `staff` (chữ thường); `user_branch_roles.branch_id = NULL` là quyền toàn công ty |

### 4.2. Các điểm đã SỬA trong tài liệu sau lần kiểm tra này
1. **Mã chi nhánh đã xóa mềm vẫn chiếm mã (T5):** ràng buộc `@@unique([tenantId, code])` không loại trừ `deleted_at`, nên mã của chi nhánh đã đóng cửa không dùng lại được. Đã bổ sung vào luồng T5.
2. **`tenants.status` không có enum/CHECK trong DB:** là chuỗi `VarChar(20)`, giá trị duy nhất được code hiện tại sử dụng là `active` (Auth so sánh `status !== 'active'`). Đã bỏ giá trị `suspended` tôi tự thêm vào sơ đồ.
3. **Kiểu `Decimal`:** `face_match_threshold` trả về từ Prisma là `Decimal` (JSON thành chuỗi), phải ép về `number` (đã ghi chú ở T1).
4. **Chưa có bản ghi `tenant_settings`:** `updatedAt` trả về `null`; riêng `autoClockoutHours` chưa có hằng số trong `system.constant.ts`.

### 4.3. Các điểm LỆCH giữa các tài liệu — cần bạn quyết định
| # | Vấn đề | Chi tiết | Đề xuất |
| :--- | :--- | :--- | :--- |
| **1** | **Vị trí cấu hình giờ chốt lịch rảnh** | `BUSINESS_RULES.md` Mục 1.2 liệt kê `availability_cutoff_day/time` thuộc `tenant_settings`; nhưng **DB đặt tại bảng `branches`** (cột `availability_cutoff_day`, `availability_cutoff_time`) | Theo DB (đặt ở `Branch`). Cập nhật lại `BUSINESS_RULES.md` cho khớp |
| **2** | **Giá trị mặc định giờ chốt** | `BUSINESS_RULES.md` ghi mặc định *Thứ 7 lúc 12:00 trưa*; **DB mặc định `'18:00'`** | Theo DB (`18:00`) hoặc đổi migration — cần bạn chọn |
| **3** | **Endpoint chưa có trong `API_CONTRACT.md`** | Contract Mục 6 chỉ có `GET /tenants/settings` và `GET /branches`. Các endpoint **T2, T4, T5, T6, T7, T8** là bổ sung của phân hệ này | Nếu duyệt, thêm vào contract Mục 6 như đã làm với `auth/google` |
| **4** | **Phòng ban nằm ở `BranchController`** | Cấu trúc ban đầu có `create-department.dto.ts` trong `tenant/` nhưng không có controller riêng cho phòng ban | Đặt route phòng ban trong `branch.controller.ts` (không thêm file mới) |
| **5** | **Giá trị khoảng hợp lệ trong DTO** | Các khoảng `faceMatchThreshold 0.50–0.99`, `maxFaceRetries 1–10`, `autoClockoutHours 1–24` là **đề xuất của tài liệu**, không có trong DB hay docs gốc (DB chỉ giới hạn `DECIMAL(3,2)`) | Bạn xác nhận hoặc điều chỉnh các khoảng này |
| **6** | **Đóng chi nhánh (T7) chỉ chặn theo nhân viên** | Soft-delete không bị ràng buộc bởi FK. Hiện chỉ kiểm tra nhân viên `active`/`probation`. Chưa xử lý: Kiosk còn hoạt động của chi nhánh, ca (`shifts`) tương lai, và các dòng `user_branch_roles` của chi nhánh đó (token vẫn còn `branchId` đã đóng) | Đề xuất: chặn thêm khi còn Kiosk chưa xóa mềm; các phần còn lại xử lý khi làm phân hệ tương ứng |
| **7** | **Bảng `holidays` chưa có nơi quản lý** | Bảng có `tenant_id`/`branch_id` nhưng cấu trúc `modules/` hiện chưa có file nào phụ trách ngày lễ. (Tôi đã nói Quản trị viên chỉnh được ngày lễ trước đó — chưa chính xác với cấu trúc hiện tại) | Quyết định ngày lễ thuộc phân hệ nào |
| **8** | **Quyền `owner` gắn chi nhánh cụ thể** | `RolesGuard` hiện coi bất kỳ dòng `role = owner` là toàn quyền, kể cả khi `branch_id` khác `NULL`; trong khi schema ghi `NULL = quyền toàn công ty (Owner)` | Quy ước: `owner` luôn có `branch_id = NULL`; hoặc siết lại guard khi code |
