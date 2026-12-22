# ĐẶC TẢ PHÂN HỆ 1: XÁC THỰC & ĐIỀU HÀNH PHIÊN (AUTH MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/auth/` ⟷ WEB ADMIN & WEB PORTAL (REACTJS)

> [!IMPORTANT]
> Tài liệu này là đặc tả nghiệp vụ và kỹ thuật bắt buộc cho Phân hệ Xác thực. Nội dung được xây dựng dựa trên `API_CONTRACT.md` (Mục 1–4, 6), `TECH_RULES.md` (Mục 3, 5) và `BUSINESS_RULES.md`, đồng thời đối chiếu trực tiếp với `backend/prisma/schema.prisma` (model `User`, `UserBranchRole`, `Employee`, `Tenant`).

---

## 0. MỤC LỤC LUỒNG NGHIỆP VỤ

| # | Luồng | Endpoint / Phạm vi | Nguồn chuẩn |
| :--- | :--- | :--- | :--- |
| **L1** | Đăng nhập bằng Email + Mật khẩu | `POST /api/v1/auth/login` | `API_CONTRACT.md` Mục 6 |
| **L2** | Đăng nhập bằng Google (OIDC) | `POST /api/v1/auth/google` | `API_CONTRACT.md` Mục 6, `google-login.dto.ts` |
| **L3** | Xác thực mọi Request riêng tư (Guard chain) | *(áp dụng toàn hệ thống)* | `API_CONTRACT.md` Mục 1, `TECH_RULES.md` Mục 3 |
| **L4** | Làm mới Token & Xoay vòng Refresh Token | `POST /api/v1/auth/refresh-token` | `API_CONTRACT.md` Mục 4, 6 |
| **L5** | Phát hiện tái sử dụng Refresh Token (Token Reuse Attack) | *(nằm trong L4)* | `API_CONTRACT.md` Mục 4 |
| **L6** | Đăng xuất phiên hiện tại | `POST /api/v1/auth/logout` | `API_CONTRACT.md` Mục 6 |
| **L7** | Thu hồi quyền truy cập tức thì (Force Revoke) | *(thủ tục nội bộ `AuthService.revokeAllSessions`)* | `schema.prisma` — `User.authVersion` |
| **L8** | Chống dò mật khẩu (Login Brute-force Protection) | *(nằm trong L1)* | `API_CONTRACT.md` Mục 3 (`ERR_TOO_MANY_REQUESTS`), `TECH_RULES.md` |
| **L9** | Lấy hồ sơ tài khoản đang đăng nhập | `GET /api/v1/auth/me` | `API_CONTRACT.md` Mục 6 |
| **L10** | Tự thay đổi mật khẩu cá nhân | `PATCH /api/v1/auth/change-password` | `API_CONTRACT.md` Mục 6 |

---

## 1. KHÁI NIỆM & NGUYÊN TẮC NỀN TẢNG

### 1.1. Các đối tượng tham gia
| Đối tượng | Mô tả | Lưu trữ |
| :--- | :--- | :--- |
| **User** | Tài khoản đăng nhập. Một User thuộc đúng **một Tenant**. Email là **duy nhất toàn hệ thống** (`users.email @unique`). | Bảng `users` |
| **Employee** | Hồ sơ nhân sự. Một User có thể liên kết tối đa một Employee (`users.employee_id`, nullable). Chủ doanh nghiệp (Owner) có thể không có Employee. | Bảng `employees` |
| **UserBranchRole** | Vai trò của User tại từng chi nhánh: `owner`, `manager`, `accountant`, `staff`. `branch_id = NULL` nghĩa là quyền cấp toàn công ty. | Bảng `user_branch_roles` |
| **Session (Phiên)** | Một lần đăng nhập trên một thiết bị. Mỗi phiên có mã `sessionId` (`sid`) riêng và đúng **một Refresh Token đang hiệu lực** tại mọi thời điểm. | Redis |
| **authVersion** | Số phiên bản xác thực của User. Tăng số này ➔ **toàn bộ Token cũ của User bị vô hiệu ngay lập tức**. | Cột `users.auth_version` (mặc định `1`) |

### 1.2. Nguyên tắc bắt buộc
1. **Stateless Backend:** Không lưu phiên trong RAM của server NestJS. Phiên được lưu ở **Redis**, danh tính được mang trong **JWT** (`TECH_RULES.md` Mục 5.3).
2. **Tenant lấy từ Token, không lấy từ Client:** `tenantId` chỉ được trích xuất từ Access Token qua `@CurrentTenant()`. Mọi `tenant_id` gửi trong Body/Query đều bị bỏ qua (`TECH_RULES.md` Mục 3.1).
3. **Fail-Closed:** Bất kỳ lỗi bất thường nào khi xác thực (Redis timeout, token sai định dạng, không tìm thấy User) ➔ **từ chối truy cập** (`TECH_RULES.md` Mục 3.4).
4. **Không tiết lộ thông tin:** Thông báo lỗi đăng nhập luôn chung chung (*"Email hoặc mật khẩu không chính xác"*), không cho biết email có tồn tại hay không.
5. **Không lưu bí mật dạng gốc:** Mật khẩu băm bằng **bcrypt** (`hashPassword`/`comparePassword` trong `common/utils/hash.util.ts`). Refresh Token chỉ lưu **mã băm SHA-256** (`sha256Hex`).
6. **Thời gian theo Server:** Mọi mốc thời gian (`iat`, `exp`, `lastUsedAt`) lấy theo đồng hồ Server, định dạng ISO 8601 UTC.

### 1.3. Cấu hình liên quan (`.env` ➔ `src/config/jwt.config.ts`, `google.config.ts`)
| Biến môi trường | Giá trị mặc định | Ý nghĩa |
| :--- | :--- | :--- |
| `JWT_ACCESS_SECRET` | *(bắt buộc)* | Khóa ký Access Token |
| `JWT_ACCESS_EXPIRATION` | `15m` | Thời hạn Access Token — **15 phút** |
| `JWT_REFRESH_SECRET` | *(bắt buộc, khác Access Secret)* | Khóa ký Refresh Token |
| `JWT_REFRESH_EXPIRATION` | `7d` | Thời hạn Refresh Token — **7 ngày** |
| `GOOGLE_CLIENT_ID` | *(tùy chọn)* | Dùng để kiểm tra `aud` của Google ID Token |

---

## 2. CẤU TRÚC TOKEN

### 2.1. Access Token (JWT, ký bằng `JWT_ACCESS_SECRET`)
Payload khớp trực tiếp với `API_CONTRACT.md` Mục 4 (`userId`, `tenantId`, `branchRoles`) và `AuthenticatedUser` trong `src/common/decorators/current-user.decorator.ts`, bổ sung `sid` và `ver` để hỗ trợ thu hồi:

```json
{
  "userId": "user-uuid",
  "tenantId": "tenant-uuid",
  "employeeId": "employee-uuid-or-null",
  "email": "manager@company.vn",
  "branchRoles": [
    { "branchId": null, "role": "owner" },
    { "branchId": "branch-uuid-1", "role": "manager" }
  ],
  "sid": "session-uuid",
  "ver": 3,
  "type": "access",
  "iat": 1763258400,
  "exp": 1763259300
}
```

| Trường | Ý nghĩa |
| :--- | :--- |
| `userId` | `users.id` (khớp `API_CONTRACT.md` Mục 4) |
| `tenantId` | `users.tenant_id` |
| `employeeId` | `users.employee_id` (hoặc `null`) |
| `branchRoles` | Danh sách `{ branchId, role }` của User |
| `sid` | Mã phiên — dùng cho Đăng xuất (L6) |
| `ver` | Giá trị `users.auth_version` tại thời điểm cấp — dùng cho Thu hồi tức thì (L7) |
| `type` | Luôn là `access`, chặn việc dùng Refresh Token thay Access Token |

> [!WARNING]
> `branchRoles` trong Access Token là **ảnh chụp tại thời điểm cấp**. Khi quyền của User thay đổi, hệ thống bắt buộc kích hoạt Luồng L7 (tăng `authVersion`) để Token cũ mất hiệu lực, không chờ Token tự hết hạn.

### 2.2. Refresh Token (JWT, ký bằng `JWT_REFRESH_SECRET`)
```json
{
  "userId": "user-uuid",
  "sid": "session-uuid",
  "jti": "refresh-token-uuid",
  "ver": 3,
  "type": "refresh",
  "iat": 1763258400,
  "exp": 1763863200
}
```
- `jti` là mã định danh **duy nhất cho mỗi lần cấp**. Mỗi lần làm mới (L4) sinh `jti` mới.
- Refresh Token **không chứa** `branchRoles` hay `tenantId` — khi làm mới, hệ thống luôn đọc lại dữ liệu mới nhất từ Database.

### 2.3. Lưu trữ phiên trên Redis
| Key | Kiểu | TTL | Nội dung |
| :--- | :--- | :--- | :--- |
| `auth:session:{sid}` | JSON | 7 ngày (gia hạn mỗi lần L4) | `{ userId, tenantId, refreshTokenHash, authVersion, userAgent, ipAddress, createdAt, lastUsedAt }` |
| `auth:user-sessions:{userId}` | JSON (`string[]`) / Set | 7 ngày | Danh sách `sid` đang hoạt động của User (phục vụ L5, L7) |
| `auth:user-ver:{userId}` | String | 15 phút | Bộ nhớ đệm `authVersion` để L3 không phải truy vấn DB mỗi Request |
| `auth:login-fail:{email}` | Counter | 15 phút | Số lần đăng nhập sai liên tiếp (L8) |

> [!CAUTION]
> `refreshTokenHash = sha256Hex(refreshToken)`. **Tuyệt đối không lưu Refresh Token dạng gốc** trong Redis, Database hay Log.

---

## 3. CHI TIẾT TỪNG LUỒNG

### LUỒNG L1 — ĐĂNG NHẬP BẰNG EMAIL + MẬT KHẨU

**Endpoint:** `POST /api/v1/auth/login` — `@Public()` (không yêu cầu Access Token)

**Request (`LoginDto`):**
```json
{
  "email": "manager@company.vn",
  "password": "MatKhau@123"
}
```
| Trường | Ràng buộc |
| :--- | :--- |
| `email` | Bắt buộc, đúng định dạng email, tối đa 255 ký tự, tự động `trim()` và chuyển chữ thường |
| `password` | Bắt buộc, chuỗi không rỗng, tối đa 128 ký tự |

**Các bước xử lý:**

```mermaid
sequenceDiagram
    participant C as Client
    participant A as AuthController
    participant S as AuthService
    participant R as Redis
    participant D as PostgreSQL
    C->>A: POST /auth/login {email, password}
    A->>S: login(dto, ip, userAgent)
    S->>R: Kiểm tra auth:login-fail:{email}
    alt Vượt ngưỡng sai (>= 5)
        S-->>C: 429 ERR_TOO_MANY_REQUESTS
    end
    S->>D: Tìm User theo email (deleted_at IS NULL) + Tenant + Employee + BranchRoles
    S->>S: comparePassword(password, passwordHash)
    alt Sai email / sai mật khẩu / không có passwordHash
        S->>R: INCR auth:login-fail:{email} (TTL 900s)
        S-->>C: 401 ERR_UNAUTHORIZED
    end
    S->>S: Kiểm tra trạng thái Tenant, Employee và BranchRoles
    S->>R: Xóa auth:login-fail:{email}
    S->>R: Tạo auth:session:{sid}, lưu sid vào auth:user-sessions:{userId}
    S-->>C: 200 {accessToken, refreshToken, user}
```

1. **Kiểm tra khóa tạm thời** (L8): nếu `auth:login-fail:{email} >= LOGIN_MAX_ATTEMPTS` (`5`) ➔ trả `429 ERR_TOO_MANY_REQUESTS`.
2. **Tìm User** theo `email`, điều kiện `deleted_at IS NULL`, kèm `tenant`, `employee`, `branchRoles`.
3. **So khớp mật khẩu** bằng `comparePassword`. Các trường hợp sau đều tăng bộ đếm sai và trả **cùng một lỗi** `401 ERR_UNAUTHORIZED`:
   - Không tìm thấy email.
   - Sai mật khẩu.
   - User chỉ đăng nhập bằng Google (`password_hash = NULL`).
4. **Kiểm tra điều kiện được phép đăng nhập** (chỉ thực hiện **sau khi** mật khẩu đúng):
   - `tenant.status` phải là `active` ➔ ngược lại `403 ERR_FORBIDDEN_ROLE` (*"Tổ chức của bạn đang tạm ngưng hoạt động"*).
   - Nếu User có liên kết Employee: `employee.status` phải thuộc `active` hoặc `probation`, và `employee.deleted_at IS NULL` ➔ ngược lại `400 ERR_EMPLOYEE_NOT_ACTIVE`.
   - User phải có **ít nhất một** `UserBranchRole` ➔ ngược lại `403 ERR_FORBIDDEN_ROLE`.
5. **Xóa bộ đếm đăng nhập sai** `auth:login-fail:{email}`.
6. **Tạo phiên mới** (mục 4.1 — Thủ tục cấp cặp Token).
7. **Trả kết quả.**

**Response thành công (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Thao tác thành công",
  "data": {
    "accessToken": "eyJhbGciOi...",
    "refreshToken": "eyJhbGciOi...",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "user-uuid",
      "email": "manager@company.vn",
      "tenantId": "tenant-uuid",
      "tenantName": "Công ty ABC",
      "employeeId": "employee-uuid",
      "fullName": "Nguyễn Văn A",
      "branchRoles": [
        { "branchId": "branch-uuid-1", "role": "manager" }
      ]
    }
  }
}
```

---

### LUỒNG L2 — ĐĂNG NHẬP BẰNG GOOGLE (OIDC)

**Endpoint:** `POST /api/v1/auth/google` — `@Public()`

**Request (`GoogleLoginDto`):**
```json
{
  "idToken": "eyJhbGciOiJSUzI1NiIsImtpZCI6..."
}
```

**Nguyên tắc nghiệp vụ:**
> [!IMPORTANT]
> Hệ thống SaaS B2B **không cho phép tự đăng ký tài khoản qua Google**. Tài khoản phải được Quản trị viên tạo trước. Google chỉ là **phương thức đăng nhập thay thế** cho tài khoản đã tồn tại trong `users`.

**Các bước xử lý:**
1. **Xác minh ID Token với Google** (qua `GoogleStrategy` / `google-auth-library` hoặc Google token verification):
   - Chữ ký hợp lệ, `aud` khớp với `GOOGLE_CLIENT_ID`, `iss` thuộc `accounts.google.com` / `https://accounts.google.com`, chưa hết hạn, `email_verified = true`.
   - Bất kỳ điều kiện nào sai ➔ `401 ERR_UNAUTHORIZED`.
2. **Tìm User theo `google_subject`** (`sub` của Google, cột `users.google_subject @unique`), điều kiện `deleted_at IS NULL`.
3. **Liên kết tài khoản lần đầu:** Nếu không tìm thấy theo `google_subject`, tìm theo `email`:
   - Tìm thấy và `google_subject` đang `NULL` ➔ cập nhật `google_subject` cho User.
   - Tìm thấy nhưng đã liên kết với một `google_subject` **khác** ➔ `401 ERR_UNAUTHORIZED`.
   - Không tìm thấy ➔ `401 ERR_UNAUTHORIZED` (*"Tài khoản chưa được cấp quyền truy cập hệ thống"*).
4. **Kiểm tra điều kiện được phép đăng nhập:** giống bước 4 của L1.
5. **Tạo phiên mới** (mục 4.1) và trả Response giống L1.

---

### LUỒNG L3 — XÁC THỰC MỌI REQUEST RIÊNG TƯ (GUARD CHAIN)

**Phạm vi:** Áp dụng tự động cho **mọi endpoint**, trừ những endpoint đánh dấu `@Public()`.

**Chuỗi kiểm tra theo thứ tự** (`APP_GUARD` trong `app.module.ts`):
1. **`JwtAuthGuard` + `JwtStrategy`** (`common/guards/jwt-auth.guard.ts`, `modules/auth/strategies/jwt.strategy.ts`):
   - Giải mã Access Token bằng `JWT_ACCESS_SECRET`; kiểm tra `type === 'access'`.
   - Token hết hạn ➔ `401 ERR_TOKEN_EXPIRED` (Client tự động gọi L4).
   - Token sai chữ ký / sai định dạng ➔ `401 ERR_UNAUTHORIZED`.
   - **So khớp `ver`** với `authVersion` hiện tại (đọc từ `auth:user-ver:{userId}`, nếu chưa có trong Redis thì đọc DB rồi ghi đệm 15 phút). Nếu lệch ➔ `401 ERR_UNAUTHORIZED`.
   - **Kiểm tra phiên `sid`** còn tồn tại trong Redis (`auth:session:{sid}`). Nếu không còn ➔ `401 ERR_UNAUTHORIZED`.
   - Gắn `request.user` theo đúng kiểu `AuthenticatedUser` (`userId`, `tenantId`, `employeeId`, `email`, `authVersion`, `branchRoles`, kèm `sessionId`).
2. **`TenantGuard`**: bắt buộc `request.user.tenantId` tồn tại, ghi vào `TenantContext` (`AsyncLocalStorage`).
3. **`RolesGuard`**: nếu endpoint có `@Roles(...)`, kiểm tra vai trò của User (`owner` toàn công ty hoặc vai trò khớp với `branchId` đang thao tác).

---

### LUỒNG L4 — LÀM MỚI TOKEN & XOAY VÒNG REFRESH TOKEN (REFRESH TOKEN ROTATION)

**Endpoint:** `POST /api/v1/auth/refresh-token` — `@Public()`

**Request (`RefreshTokenDto`):**
```json
{
  "refreshToken": "eyJhbGciOi..."
}
```

**Các bước xử lý:**
1. **Xác minh Refresh Token** bằng `JWT_REFRESH_SECRET`, yêu cầu `type === 'refresh'`. Sai chữ ký hoặc hết hạn ➔ `401 ERR_UNAUTHORIZED`.
2. **Đọc phiên** `auth:session:{sid}`. Không tồn tại ➔ `401 ERR_UNAUTHORIZED`.
3. **So khớp mã băm:** `sha256Hex(refreshToken)` phải bằng `refreshTokenHash` đang lưu trong phiên. Nếu **không khớp** ➔ kích hoạt **Luồng L5 (Token Reuse Attack)**.
4. **Đọc lại dữ liệu mới nhất từ Database** (User, Tenant, Employee, BranchRoles) và kiểm tra:
   - `ver` trong Refresh Token bằng `users.auth_version` hiện tại.
   - Các điều kiện giống bước 4 của L1 (`Tenant` đang `active`, `Employee` hợp lệ, còn `branchRoles`).
   - Nếu không đạt ➔ xóa phiên, trả lỗi tương ứng.
5. **Xoay vòng:** sinh `jti` mới, ký cặp Access Token + Refresh Token mới, cập nhật `refreshTokenHash` và `lastUsedAt` trong `auth:session:{sid}`, gia hạn TTL phiên thêm 7 ngày.
6. **Trả về** cặp Token mới **kèm thông tin `user` mới nhất** (giống cấu trúc Response của L1) để ứng dụng Web đồng bộ lại hồ sơ và quyền hạn khi tải lại trang mà không cần thêm endpoint phụ.

---

### LUỒNG L5 — PHÁT HIỆN TÁI SỬ DỤNG REFRESH TOKEN (TOKEN REUSE ATTACK)

**Kích hoạt:** Tại bước 3 của L4, khi Refresh Token có chữ ký hợp lệ, phiên `sid` còn tồn tại, nhưng mã băm **không khớp** với `refreshTokenHash` hiện hành của phiên.

**Hành động bắt buộc** (`API_CONTRACT.md` Mục 4.2):
1. Gọi `revokeAllSessions(userId, tenantId)` (tăng `users.auth_version` thêm 1 trong Database, xóa toàn bộ phiên Redis của User và xóa `auth:user-ver:{userId}`).
2. Ghi log cảnh báo bảo mật (`warn`) gồm `userId`, `tenantId`, `sid`.
3. Trả `401 ERR_UNAUTHORIZED` (*"Phiên đăng nhập không còn hợp lệ, vui lòng đăng nhập lại"*).

---

### LUỒNG L6 — ĐĂNG XUẤT PHIÊN HIỆN TẠI

**Endpoint:** `POST /api/v1/auth/logout` — yêu cầu Access Token hợp lệ

**Các bước xử lý:**
1. Lấy `sid` và `userId` từ Access Token đã xác thực.
2. Xóa `auth:session:{sid}` và loại `sid` khỏi danh sách phiên `auth:user-sessions:{userId}`.
3. Trả `200 OK` (`data: null`).

---

### LUỒNG L7 — THU HỒI QUYỀN TRUY CẬP TỨC THÌ (FORCE REVOKE — NỘI BỘ)

**Bản chất:** Phương thức `AuthService.revokeAllSessions(userId, tenantId)` được экспоrt từ `AuthModule` để nội bộ Auth (L5) hoặc các phân hệ khác (`employee`, `tenant`) gọi khi:
- Nhân viên bị đình chỉ (`suspended`) hoặc nghỉ việc (`terminated`).
- Thay đổi vai trò chi nhánh (`UserBranchRole`) hoặc đổi mật khẩu.
- Xóa mềm tài khoản User.

**Thứ tự thực thi an toàn:**
1. Cập nhật Database trước: `UPDATE users SET auth_version = auth_version + 1`.
2. Xóa toàn bộ `auth:session:{sid}` và `auth:user-sessions:{userId}`, `auth:user-ver:{userId}` trên Redis.

---

### LUỒNG L8 — CHỐNG DÒ MẬT KHẨU (LOGIN BRUTE-FORCE PROTECTION)

| Hằng số (`system.constant.ts`) | Giá trị | Ý nghĩa |
| :--- | :--- | :--- |
| `LOGIN_MAX_ATTEMPTS` | `5` | Số lần đăng nhập sai tối đa liên tiếp |
| `LOGIN_LOCK_SECONDS` | `900` (15 phút) | Thời gian cửa sổ đếm & khóa tạm thời |

- Dùng `RedisService.incrementWithWindow('auth:login-fail:' + email, LOGIN_LOCK_SECONDS)`.
- Khi đạt `>= 5` lần sai ➔ trả `429 ERR_TOO_MANY_REQUESTS`.
- Khi đăng nhập đúng ➔ xóa key `auth:login-fail:{email}`.

---

### LUỒNG L9 — LẤY HỒ SƠ TÀI KHOẢN ĐANG ĐĂNG NHẬP (`GET /api/v1/auth/me`)

- **Quyền truy cập:** Mọi tài khoản đã đăng nhập hợp lệ.
- **Xử lý:** Đọc lại `User` kèm `Tenant`, `Employee` (nếu có và `deletedAt === null`) và `UserBranchRole` trực tiếp từ Database, kiểm tra `assertUserCanAuthenticate(user)`, trả về hồ sơ `AuthMeProfile` (gồm cả `phone`, `hasPassword`, `googleLinked`, thông tin nhân sự rút gọn `employee` và `branchRoles`) để Web Admin / Web Portal khôi phục phiên khi F5 trang mà không cần ép xoay Refresh Token.

---

### LUỒNG L10 — TỰ THAY ĐỔI MẬT KHẨU CÁ NHÂN (`PATCH /api/v1/auth/change-password`)

- **Quyền truy cập:** Mọi tài khoản đã đăng nhập hợp lệ (hỗ trợ cả `owner` có `employeeId = null` lẫn nhân sự thông thường).
- **Request Body (`ChangePasswordDto` — `dto/change-password.dto.ts`):**
  - `currentPassword` (tùy chọn nếu tài khoản Google chưa từng đặt mật khẩu; bắt buộc nếu đã có `passwordHash`).
  - `newPassword` (`8..128` ký tự, không được trùng mật khẩu hiện tại).
- **Xử lý bảo mật:**
  1. Nếu mật khẩu hiện tại sai ➔ trả `400 ERR_VALIDATION` (tránh trả `401` làm Frontend hiểu nhầm hết hạn Access Token).
  2. Băm `newPassword`, cập nhật `passwordHash` đồng thời tăng `authVersion = authVersion + 1`.
  3. Thu hồi toàn bộ phiên cũ trên các thiết bị khác trong Redis, khởi tạo cặp `AuthTokenResponse` mới cho phiên hiện tại và ghi vết kiểm toán vào `audit_logs` (`targetTable: 'users'`, `selfPasswordChanged: true`).

---

## 4. CẤU TRÚC MÃ NGUỒN PHÂN HỆ (`backend/src/modules/auth/`)

| File | Trách nhiệm |
| :--- | :--- |
| `dto/login.dto.ts` | `LoginDto { email, password }` |
| `dto/google-login.dto.ts` | `GoogleLoginDto { idToken }` |
| `dto/refresh-token.dto.ts` | `RefreshTokenDto { refreshToken }` |
| `dto/change-password.dto.ts` | `ChangePasswordDto { currentPassword?, newPassword }` |
| `strategies/jwt.strategy.ts` | Giải mã Access Token, kiểm tra `type`, `ver`, `sid` ➔ trả `AuthenticatedUser` (L3) |
| `strategies/google.strategy.ts` | Xác minh Google ID Token, trả về `{ sub, email, emailVerified }` (L2) |
| `auth.service.ts` | Toàn bộ nghiệp vụ L1–L10, quản lý `User` / `UserBranchRole` nội bộ và `revokeAllSessions` |
| `auth.controller.ts` | 6 endpoints: `POST /auth/login`, `POST /auth/google`, `POST /auth/refresh-token`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/change-password` |
| `auth.module.ts` | Đăng ký `JwtModule`, `PassportModule`, `JwtStrategy`, `GoogleStrategy`; export `AuthService` |

---

## 5. CÁC QUYẾT ĐỊNH KỸ THUẬT ĐÃ CHỐT

| # | Hạng mục | Quyết định đã thống nhất |
| :--- | :--- | :--- |
| **1** | Lưu trữ phiên & Refresh Token | Lưu mã băm SHA-256 trên **Redis** + kiểm soát thu hồi bằng cột `users.auth_version` có sẵn trong `schema.prisma` (không tạo bảng `auth_sessions`). |
| **2** | Payload Access Token | Dùng trường `userId`, `tenantId`, `branchRoles` khớp `API_CONTRACT.md` Mục 4, kèm `sid`, `ver`, `type: 'access'`. |
| **3** | Danh mục Endpoints | Bao gồm 6 endpoints trong `API_CONTRACT.md`: `login`, `google`, `refresh-token`, `logout`, `me`, `change-password`. |
| **4** | Chống Brute-force đăng nhập | Khóa 15 phút (`LOGIN_LOCK_SECONDS = 900`) sau 5 lần sai liên tiếp (`LOGIN_MAX_ATTEMPTS = 5`), trả mã `ERR_TOO_MANY_REQUESTS` (`429`). |
| **5** | Xác thực Kiosk | Tách riêng tại Phân hệ Sinh trắc học & Kiosk (`kiosk_pairing_tokens`, `kiosks.api_key_hash`). |
