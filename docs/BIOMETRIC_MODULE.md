# ĐẶC TẢ PHÂN HỆ 4: SINH TRẮC HỌC & THIẾT BỊ KIOSK (BIOMETRIC & KIOSK MODULE SPECIFICATION)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# PHẠM VI: `backend/src/modules/biometric/` ⟷ WEB ADMIN ⟷ WEB KIOSK ⟷ WEB NHÂN VIÊN (REACTJS)

> [!IMPORTANT]
> Tài liệu này đặc tả toàn bộ quy tắc nghiệp vụ, pháp lý dữ liệu sinh trắc học (GDPR & Nghị định 13/2023/NĐ-CP), cơ chế ghép đôi và xác thực thiết bị Kiosk theo nguyên tắc Đặc quyền tối thiểu, cùng thuật toán đối sánh vector `pgvector` của **Phân hệ 4 (`biometric/`)**. Nội dung bám sát `API_CONTRACT.md` (Mục 3, 5.1, 5.2), `BUSINESS_RULES.md` (Mục 1.2, 3), `TECH_RULES.md` (Mục 2, 3, 4) và đối chiếu trực tiếp với `backend/prisma/schema.prisma`.

---

## 0. MỤC LỤC CÁC LUỒNG NGHIỆP VỤ

| Mã luồng | Tên luồng nghiệp vụ | Endpoint / Phạm vi | Controller / Thành phần | Quyền / Cơ chế xác thực |
| :--- | :--- | :--- | :--- | :--- |
| **B1** | Ghi nhận Đồng thuận Sinh trắc học (Consent) | `POST /api/v1/biometrics/consents` | `BiometricController` | Nhân viên tự xác nhận, hoặc `owner`/`manager` |
| **B2** | Đăng ký Mẫu Khuôn mặt 512 chiều (Chống trùng mặt & kiểm tra đồng nhất góc) | `POST /api/v1/biometrics/enroll` *(đã có trong `API_CONTRACT.md` 5.1)* | `BiometricController` | **Chỉ `owner`, `manager` (đúng chi nhánh)** |
| **B3** | Xem trạng thái dữ liệu khuôn mặt của Nhân sự | `GET /api/v1/biometrics/employees/:employeeId` | `BiometricController` | `owner`, `manager` (đúng chi nhánh), hoặc bản thân |
| **B4** | Thu hồi & Xóa vật lý dữ liệu mặt (GDPR / Nghỉ việc) | `DELETE /api/v1/biometrics/employees/:employeeId` | `BiometricController` | `owner`, `manager` (đúng chi nhánh), hoặc bản thân |
| **B5** | Sinh mã ghép đôi Thiết bị Kiosk (6 ký tự, hạn 10 phút) | `POST /api/v1/kiosks/pairing-tokens` | `KioskController` | `owner`, `manager` (đúng chi nhánh) |
| **B6** | Ghép đôi Máy tính bảng Kiosk & Cấp Kiosk API Key | `POST /api/v1/kiosks/pair` | `KioskController` | `@Public()` + kiểm tra `tokenCode` một lần |
| **B7** | Kiosk gửi tín hiệu sống (Ping Heartbeat) | `POST /api/v1/kiosks/heartbeat` | `KioskController` | Xác thực bằng `X-Kiosk-Key` |
| **B8** | Danh sách, Tạm khóa & Gỡ bỏ (Xóa mềm) Kiosk | `GET`, `PATCH`, `DELETE /api/v1/kiosks...` | `KioskController` | `owner`, `manager` (đúng chi nhánh) |
| **B9** | Nhận diện Khuôn mặt bằng `pgvector` & Ghi Log đối sánh | Hàm lõi `BiometricService.verifyFaceFromKiosk` (+ endpoint kiểm thử) | `BiometricService` | Kiosk (`X-Kiosk-Key`), gọi bởi `AttendanceModule` |
| **B10** | API nội bộ cho các Phân hệ khác (`attendance`, `employee`) | *(Các hàm export từ `BiometricService`)* | `BiometricService` | Nội bộ Backend |

---

## 1. KIẾN TRÚC DỮ LIỆU & NGUYÊN TẮC BẢO MẬT CỐT LÕI

### 1.1. Sơ đồ Thực thể Sinh trắc học & Kiosk (`schema.prisma` dòng 367–457)

```mermaid
erDiagram
    EMPLOYEE ||--o| BIOMETRIC_CONSENT : "ký 1 bản đồng thuận"
    EMPLOYEE ||--o{ FACE_EMBEDDING_SAMPLE : "lưu tối đa các góc mặt"
    EMPLOYEE ||--o{ BIOMETRIC_DELETION_LOG : "lịch sử xóa vật lý GDPR"
    BRANCH ||--o{ KIOSK : "đặt các máy tính bảng Kiosk"
    BRANCH ||--o{ KIOSK_PAIRING_TOKEN : "mã ghép đôi tạm thời"
    KIOSK ||--o{ FACE_VERIFICATION_LOG : "ghi log mọi lượt quẹt mặt"

    BIOMETRIC_CONSENT {
        uuid id PK
        uuid tenant_id
        uuid employee_id FK,UK
        timestamptz consented_at
        timestamptz revoked_at "NULL = đang hiệu lực"
    }
    FACE_EMBEDDING_SAMPLE {
        uuid id PK
        uuid tenant_id
        uuid employee_id FK
        vector_512 descriptor "pgvector 512 float"
        string model_version "mobilefacenet_v1"
        string angle_label "front | left_45 | right_45"
        timestamptz created_at
    }
    BIOMETRIC_DELETION_LOG {
        uuid id PK
        uuid tenant_id
        uuid employee_id
        timestamptz deleted_at
        string reason
        uuid performed_by "nullable (hệ thống tự xóa)"
    }
    KIOSK {
        uuid id PK
        uuid tenant_id FK
        uuid branch_id FK
        string device_name
        string device_code "Unique theo tenant_id"
        string api_key_hash "SHA-256 của khóa Kiosk"
        string status "active | inactive"
        timestamptz last_seen_at
        timestamptz deleted_at "Soft Delete"
    }
    KIOSK_PAIRING_TOKEN {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        string token_code "Mã 6 số/ký tự"
        timestamptz expires_at
        timestamptz used_at "NULL = chưa dùng"
    }
    FACE_VERIFICATION_LOG {
        uuid id PK
        uuid tenant_id
        uuid branch_id
        uuid kiosk_id FK
        uuid employee_id "nullable nếu no_match"
        enum result "matched | no_match | liveness_failed"
        decimal confidence_score "Decimal(5,4): 0.0000..1.0000"
        string idempotency_key UK
        timestamptz occurred_at
    }
```

### 1.2. 5 Nguyên tắc An toàn & Pháp lý Bắt buộc
1. **Không lưu ảnh mặt gốc trong bảng Vector — Chỉ lưu Vector 512 chiều (`BUSINESS_RULES.md` Mục 3.2):**
   - Quá trình phát hiện khuôn mặt và kiểm tra thực thể sống (Liveness Detection: chớp mắt, nghiêng đầu) diễn ra trên **Edge AI của Trình duyệt Web Kiosk / Web Admin (ReactJS)**.
   - Backend chỉ nhận và lưu mảng **512 số thực chuẩn hóa** (`vector(512)`), không thể tái tạo ngược thành ảnh khuôn mặt gốc của người lao động.
2. **Bắt buộc có Đồng thuận trước khi thu thập (`BUSINESS_RULES.md` Mục 3.1 — GDPR & Nghị định 13/2023/NĐ-CP):**
   - Mọi thao tác lưu mẫu mặt (Luồng **B2**) bắt buộc kiểm tra nhân viên đã có bản ghi `biometric_consents` với `revoked_at IS NULL`. Nếu chưa đồng thuận hoặc đã thu hồi ➔ chặn ngay lập tức.
3. **Xóa vật lý Vector khi thu hồi / nghỉ việc (Ngoại lệ có chủ đích của Soft Delete):**
   - Khác với hồ sơ nhân sự hay chi nhánh (dùng Soft Delete), riêng bảng `face_embedding_samples` **bắt buộc xóa vật lý (`DELETE`)** khi nhân viên rút lại sự đồng thuận hoặc nghỉ việc, đồng thời ghi vết kiểm toán bất biến vào `biometric_deletion_logs` (`BUSINESS_RULES.md` Mục 3.1).
4. **Nguyên tắc Đặc quyền tối thiểu cho Kiosk (`TECH_RULES.md` Mục 3.3):**
   - Thiết bị Kiosk đặt ở cửa ra vào **không đăng nhập bằng tài khoản `User` (JWT)** của Quản lý.
   - Kiosk dùng khóa riêng `X-Kiosk-Key: ksk_...` (đối chiếu bằng `sha256Hex` với `kiosks.api_key_hash` và so sánh hằng thời gian `timingSafeEqual`).
   - Khóa Kiosk chỉ hợp lệ trên các API dành riêng cho Kiosk (`heartbeat`, `verify-face`, `fallback-code`, `sync-offline-batch`), **tuyệt đối không thể gọi** API xem danh sách nhân viên, lương hay cấu hình công ty.
5. **Cô lập Tenant trong truy vấn `pgvector` (`TECH_RULES.md` Mục 3.1):**
   - Mọi truy vấn tìm kiếm tương đồng Cosine (`<=>`) trong `VectorHelper.findClosestEmployeeByFace` bắt buộc gắn điều kiện cứng `WHERE f.tenant_id = :tenantId AND e.tenant_id = :tenantId`, đảm bảo vector khuôn mặt giữa các công ty khác nhau không bao giờ giao thoa.

---

## 2. CHI TIẾT TỪNG LUỒNG NGHIỆP VỤ

### PHẦN A — QUẢN LÝ DỮ LIỆU SINH TRẮC HỌC (`BiometricController` — `/api/v1/biometrics`)

---

### LUỒNG B1 — GHI NHẬN ĐỒNG THUẬN SINH TRẮC HỌC (CONSENT)

**Endpoint:** `POST /api/v1/biometrics/consents`
- **Quyền truy cập:**
  - Nhân viên đăng nhập trên Cổng Web Nhân viên tự bấm *"Tôi đồng ý cung cấp dữ liệu khuôn mặt để chấm công"* (`employeeId === user.employeeId`), **hoặc**
  - `owner` / `manager` (đúng chi nhánh của nhân viên) ghi nhận khi nhân viên ký biên bản đồng thuận trực tiếp khi nhận việc.

**Request Body:**
```json
{
  "employeeId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
}
```

**Các bước xử lý:**
1. Kiểm tra nhân viên qua `EmployeeService.getActiveEmployeeOrThrow(tenantId, employeeId)` (phải đang `active` hoặc `probation`, chưa xóa mềm).
2. Kiểm tra quyền: người gọi là chính nhân viên đó (`user.employeeId === employeeId`) hoặc là `owner`/`manager` thuộc phạm vi `employee.branchId`.
3. Thực hiện `prisma.biometricConsent.upsert` theo `employeeId`:
   - Nếu chưa có: tạo mới với `consentedAt = nowUtc()`, `revokedAt = null`.
   - Nếu trước đó từng thu hồi (`revokedAt !== null`): cấp lại đồng thuận mới (`consentedAt = nowUtc()`, `revokedAt = null`).
   - Nếu đang có hiệu lực sẵn: giữ nguyên (idempotent).
4. Trả `200 OK` kèm trạng thái đồng thuận.

---

### LUỒNG B2 — ĐĂNG KÝ MẪU KHUÔN MẶT (ENROLLMENT & ANTI-DUPLICATE)

**Endpoint:** `POST /api/v1/biometrics/enroll` *(Khớp 100% `API_CONTRACT.md` Mục 5.1)*
- **Quyền truy cập:** **Chỉ `@Roles(BranchRole.owner, BranchRole.manager)`** (đúng chi nhánh của nhân viên).
  - **Lý do bảo mật:** Tuyệt đối **cấm `staff` tự gọi API đăng ký/thay đổi mẫu mặt từ nhà** để ngăn nhân viên tự ý chụp mặt người nhà hoặc đồng nghiệp tráo vào hồ sơ của mình. Việc thu mẫu khuôn mặt bắt buộc diễn ra dưới sự giám sát của Quản lý/Nhân sự.

**Request Payload (`EnrollFaceDto` — `dto/enroll-face.dto.ts`):**
```json
{
  "employeeId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "angleLabel": "front",
  "modelVersion": "mobilefacenet_v1",
  "descriptor": [0.0123, -0.0456, 0.0891, "... đúng 512 số thực ..."]
}
```

| Trường | Bắt buộc | Ràng buộc hợp lệ |
| :--- | :---: | :--- |
| `employeeId` | **Có** | UUID nhân viên đang `active` hoặc `probation` trong Tenant |
| `angleLabel` | **Có** | Thuộc tập góc chuẩn: `front` \| `left_45` \| `right_45` \| `up_15` \| `down_15` (tối đa 20 ký tự) |
| `modelVersion` | Tùy chọn | Chuỗi tối đa 50 ký tự, mặc định `"mobilefacenet_v1"` |
| `descriptor` | **Có** | Mảng đúng **512 số thực hữu hạn** (`ArrayMinSize(512)`, `ArrayMaxSize(512)`), vector không được là vector 0 (`norm > 0`) |

**Các bước xử lý (Bổ sung Chống trùng mặt & Kiểm tra đồng nhất góc):**

```mermaid
sequenceDiagram
    participant Admin as Web Admin (Owner/Manager)
    participant B as BiometricService
    participant E as EmployeeService
    participant V as VectorHelper (pgvector)
    participant DB as PostgreSQL
    Admin->>B: POST /biometrics/enroll {employeeId, angleLabel, descriptor}
    B->>E: getActiveEmployeeOrThrow(tenantId, employeeId)
    B->>B: Kiểm tra quyền Owner/Manager đúng chi nhánh (chặn Staff)
    B->>DB: Kiểm tra biometric_consents (revoked_at IS NULL)
    alt Chưa có đồng thuận
        B-->>Admin: 400 ERR_VALIDATION
    end
    B->>V: Quét trùng khuôn mặt với mọi nhân sự KHÁC trong cùng Tenant
    alt Trùng mặt người khác (score >= faceMatchThreshold)
        B-->>Admin: 409 ERR_CONFLICT (Khuôn mặt đã thuộc về nhân sự khác!)
    end
    B->>V: Kiểm tra độ đồng nhất với các góc đã lưu của CHÍNH nhân sự này
    alt Khác người hoàn toàn (score < 0.65 so với mẫu gốc)
        B-->>Admin: 400 ERR_VALIDATION (Góc chụp không khớp khuôn mặt gốc!)
    end
    B->>DB: Xóa mẫu cũ trùng angleLabel + Lưu mẫu mới trong Transaction
    B-->>Admin: 201 {employeeId, angleLabel, totalSamples, enrolledAngles}
```

1. Kiểm tra nhân viên đang hoạt động (`getActiveEmployeeOrThrow`) và kiểm tra người gọi bắt buộc là `owner` hoặc `manager` thuộc phạm vi `employee.branchId`.
2. Kiểm tra bản ghi `BiometricConsent`: nếu không tồn tại hoặc `revokedAt !== null` ➔ ném lỗi `400 ERR_VALIDATION` (*"Nhân sự chưa xác nhận đồng thuận thu thập dữ liệu sinh trắc học."*).
3. Kiểm tra chuẩn toán học của `descriptor`: đủ 512 chiều, không chứa `NaN`/`Infinity`, độ dài Euclid $\lVert v \rVert_2 > 0$.
4. **Kiểm tra chống đăng ký 1 khuôn mặt cho 2 tài khoản (Face Deduplication):**
   - Dùng `pgvector` tìm độ tương đồng cao nhất của `descriptor` trên toàn bộ mẫu mặt của **các nhân viên khác** (`f.employee_id != dto.employeeId`, cùng `tenantId` và cùng `modelVersion`, nhân viên chưa xóa mềm).
   - Nếu tồn tại nhân viên khác có `score >= faceMatchThreshold` (ngưỡng công ty, mặc định `0.85`) ➔ **chặn ngay `409 ERR_CONFLICT`**: *"Khuôn mặt này đã được đăng ký cho nhân sự [employeeCode - fullName], không thể đăng ký trùng sang hồ sơ khác."*
5. **Kiểm tra đồng nhất giữa các góc chụp của cùng 1 nhân sự (Self-Consistency Check):**
   - Nếu nhân sự `dto.employeeId` đã có sẵn mẫu mặt khác góc (ví dụ đã có `front`, nay chụp thêm `left_45`) với cùng `modelVersion`, kiểm tra độ tương đồng cao nhất với các mẫu hiện có của chính nhân sự đó.
   - Nếu `score < 0.65` (tức mẫu mới là của một người khác hoàn toàn — do có người đi ngang qua sau lưng lúc chụp hoặc cố tình ghép mặt 2 người vào 1 hồ sơ) ➔ **chặn `400 ERR_VALIDATION`**: *"Mẫu góc mặt vừa chụp lệch quá xa so với khuôn mặt gốc của nhân sự này. Vui lòng chụp lại khi chỉ có 1 người trong khung hình."*
6. Thực hiện cập nhật mẫu theo góc chụp trong Transaction: xóa mẫu `angleLabel` cũ (nếu có) và chèn mẫu mới qua `VectorHelper.insertFaceEmbedding(...)`.
7. Trả `201 Created` kèm tổng số góc đã đăng ký của nhân viên (không trả ngược mảng 512 số ra ngoài Response).

---

### LUỒNG B3 — XEM TRẠNG THÁI SINH TRẮC HỌC CỦA NHÂN SỰ

**Endpoint:** `GET /api/v1/biometrics/employees/:employeeId`
- **Quyền truy cập:** `owner`, `manager` (đúng chi nhánh), hoặc chính nhân viên.
- **Mục đích:** Để màn hình Hồ sơ Nhân sự trên Web Admin / Cổng Web Nhân viên hiển thị trạng thái *"Đã đăng ký 3/3 góc mặt (`front`, `left_45`, `right_45`)"* hay *"Chưa đăng ký"*.
- **Bảo mật:** Chỉ trả metadata (`hasActiveConsent`, `consentedAt`, `revokedAt`, danh sách `{ id, angleLabel, modelVersion, createdAt }`), **tuyệt đối không trả cột `descriptor` (mảng vector gốc)** ra khỏi Server.

---

### LUỒNG B4 — THU HỒI ĐỒNG THUẬN & XÓA VẬT LÝ MẪU MẶT (GDPR ERASURE)

**Endpoint:** `DELETE /api/v1/biometrics/employees/:employeeId`
- **Quyền truy cập:** `owner`, `manager` (đúng chi nhánh), hoặc chính nhân viên rút lại đồng thuận.
- **Query / Body tùy chọn:** `reason` (mặc định `"Nhân sự hoặc quản trị viên yêu cầu xóa dữ liệu sinh trắc học"`).

**Các bước xử lý (trong 1 Transaction nguyên tử):**
1. Kiểm tra nhân viên thuộc `tenantId` (`EmployeeService.getEmployeeOrThrow`) và kiểm tra quyền truy cập.
2. Đếm và **xóa vật lý (`deleteMany`)** toàn bộ bản ghi trong `face_embedding_samples` của `(tenantId, employeeId)`.
3. Nếu có `biometric_consents` đang hiệu lực: cập nhật `revokedAt = nowUtc()`.
4. Ghi nhật ký bắt buộc vào bảng `biometric_deletion_logs`:
   - `tenantId`, `employeeId`, `reason`, `performedBy = user.userId`, `deletedAt = nowUtc()`.
5. Trả `200 OK` kèm số lượng mẫu mặt đã xóa vĩnh viễn.

---

### PHẦN B — QUẢN LÝ & XÁC THỰC THIẾT BỊ KIOSK (`KioskController` — `/api/v1/kiosks`)

---

### LUỒNG B5 — TẠO MÃ GHÉP ĐÔI KIOSK (PAIRING TOKEN)

**Endpoint:** `POST /api/v1/kiosks/pairing-tokens`
- **Quyền truy cập:** `@Roles(BranchRole.owner, BranchRole.manager)`
- **Mục đích:** Quản trị viên đứng trên Web Admin bấm *"Thêm máy chấm công Kiosk mới"* cho chi nhánh ➔ hệ thống sinh mã 6 chữ số có hiệu lực trong **10 phút** để nhập lên màn hình máy tính bảng tại cửa hàng.

**Request Body:**
```json
{
  "branchId": "branch-uuid"
}
```

**Các bước xử lý:**
1. Kiểm tra chi nhánh đang hoạt động qua `TenantService.getActiveBranchOrThrow(tenantId, branchId)` (`RolesGuard` tự động kiểm tra quyền `manager` trên `branchId`).
2. Sinh ngẫu nhiên mã `tokenCode` gồm **6 chữ số** (`crypto.randomInt(100000, 1000000)`), kiểm tra không trùng với bất kỳ mã nào đang còn hạn và chưa sử dụng (`usedAt: null, expiresAt > nowUtc()`).
3. Lưu vào `kiosk_pairing_tokens` với `expiresAt = nowUtc() + 10 phút`.
4. Trả `201 Created`: `{ tokenCode: "482910", branchId, expiresAt }`.

---

### LUỒNG B6 — GHÉP ĐÔI MÁY TÍNH BẢNG KIOSK (PAIR DEVICE)

**Endpoint:** `POST /api/v1/kiosks/pair` — `@Public()` (vì máy tính bảng mới khui hộp chưa có Token)

**Request Payload (`PairKioskDto` — `dto/pair-kiosk.dto.ts`):**
```json
{
  "tokenCode": "482910",
  "branchId": "branch-uuid-tuy-chon",
  "deviceName": "iPad Cửa Chính Tầng 1",
  "deviceCode": "KIOSK_HN_01"
}
```
*(Nếu Client không truyền `deviceCode`, hệ thống tự sinh mã duy nhất dạng `KIOSK_<6 ký tự>`).*

**Các bước xử lý:**

```mermaid
sequenceDiagram
    participant Tab as Web Kiosk (Trình duyệt)
    participant K as KioskController / BiometricService
    participant R as Redis
    participant DB as PostgreSQL
    Tab->>K: POST /kiosks/pair {tokenCode, deviceName, deviceCode}
    K->>R: Chống dò mã ghép đôi theo IP (tối đa 5 lần sai / 5 phút)
    K->>DB: Tìm kiosk_pairing_tokens (tokenCode, used_at IS NULL, expires_at > NOW)
    alt Mã sai / hết hạn / đã dùng
        K->>R: Tăng bộ đếm sai theo IP
        K-->>Tab: 401 ERR_UNAUTHORIZED
    end
    K->>DB: $transaction: đánh dấu used_at = NOW + tạo bản ghi kiosks (lưu api_key_hash)
    K-->>Tab: 201 {kioskId, apiKey: "ksk_...", tenantId, branchId, settings}
```

1. **Chống Brute-force mã 6 số:** Giới hạn theo IP qua `RedisService.incrementWithWindow('kiosk:pair-fail:' + ip, 300)` — sai quá 5 lần trong 5 phút trả `429 ERR_TOO_MANY_REQUESTS`.
2. Tìm `KioskPairingToken` có `tokenCode` khớp, `usedAt === null`, `expiresAt > nowUtc()` (và khớp `branchId` nếu Client có truyền kèm). Không thấy ➔ tăng đếm sai, trả `401 ERR_UNAUTHORIZED` (*"Mã ghép đôi không hợp lệ hoặc đã hết hạn."*).
3. Kiểm tra chi nhánh của mã ghép đôi vẫn đang hoạt động (`TenantService.getActiveBranchOrThrow`).
4. Kiểm tra trùng `deviceCode` trong cùng `tenantId` (kể cả thiết bị đã xóa mềm do `@@unique([tenantId, deviceCode])`).
5. Sinh khóa bí mật độ dài cao: `rawApiKey = "ksk_" + randomBytes(32).toString("hex")` và băm `apiKeyHash = sha256Hex(rawApiKey)`.
6. Trong 1 Transaction:
   - Cập nhật `kiosk_pairing_tokens.used_at = nowUtc()` (có điều kiện `usedAt: null` chống 2 thiết bị bấm cùng mili-giây).
   - Tạo bản ghi `Kiosk` (`status = "active"`, `lastSeenAt = nowUtc()`, `apiKeyHash`).
7. Trả `201 Created` gồm `kioskId`, **`apiKey` (`rawApiKey` — chỉ hiển thị duy nhất 1 lần này)**, thông tin chi nhánh và `settings` (`maxFaceRetries` từ `TenantService.getSettings`) để Web Kiosk lưu vào bộ nhớ cục bộ của thiết bị Kiosk.

---

### LUỒNG B7 — KIOSK PING HEARTBEAT (`TECH_RULES.md` Mục 3.3)

**Endpoint:** `POST /api/v1/kiosks/heartbeat` — `@Public()` + xác thực `X-Kiosk-Key`
- **Header bắt buộc từ Kiosk:**
  ```http
  X-Kiosk-Id: <UUID_CỦA_KIOSK>
  X-Kiosk-Key: ksk_<64_KÝ_TỰ_HEX>
  ```
- **Các bước xử lý:**
  1. Xác thực cặp `(X-Kiosk-Id, X-Kiosk-Key)` qua thủ tục `authenticateKiosk(...)`:
     - Tìm `Kiosk` theo `id = kioskId`, `deletedAt: null`, `status: 'active'`.
     - So sánh hằng thời gian (`timingSafeEqual`) giữa `sha256Hex(rawKey)` và `kiosk.apiKeyHash`. Sai hoặc Kiosk bị khóa ➔ `401 ERR_UNAUTHORIZED`.
  2. Cập nhật `kiosk.lastSeenAt = nowUtc()`.
  3. Trả về cấu hình mới nhất cho Kiosk (`maxFaceRetries`, `faceMatchThreshold`, `serverTimeUtc: nowUtc().toISOString()`) để Kiosk luôn đồng bộ ngưỡng thử lại.

---

### LUỒNG B8 — QUẢN TRỊ DANH SÁCH, KHÓA & GỠ KIOSK TRÊN WEB ADMIN

1. **`GET /api/v1/kiosks`**:
   - Quyền: `@Roles(owner, manager)`. Lọc theo `tenantId`, `deletedAt: null`, phạm vi `branchId` của `manager`, phân trang.
   - **Không bao giờ** trả cột `apiKeyHash`.
2. **`PATCH /api/v1/kiosks/:kioskId/status`**:
   - Quyền: `@Roles(owner, manager)` (kiểm tra phạm vi `kiosk.branchId`).
   - Cho phép chuyển `status` giữa `'active'` và `'inactive'` (tạm khóa máy tính bảng từ xa khi nghi ngờ mất thiết bị).
3. **`DELETE /api/v1/kiosks/:kioskId`**:
   - Quyền: `@Roles(owner)`.
   - Xóa mềm (`deletedAt = nowUtc()`, `status = 'inactive'`). Giữ nguyên lịch sử `face_verification_logs` cũ nhưng thiết bị lập tức mất quyền gọi API, đồng thời mở khóa cho phép đóng chi nhánh ở Phân hệ 2 (`TenantService.deleteBranch`).

---

### PHẦN C — LÕI NHẬN DIỆN KHUÔN MẶT `PGVECTOR` & RANH GIỚI VỚI PHÂN HỆ CHẤM CÔNG

---

### LUỒNG B9 — ĐỐI SÁNH VECTOR KHUÔN MẶT & GHI LOG XÁC THỰC

#### Mối quan hệ kiến trúc giữa `biometric/` (Phân hệ 4) và `attendance/` (Phân hệ 6)
Theo `API_CONTRACT.md` Mục 5.2 & Mục 6:
- Endpoint chấm công trực tuyến mà Kiosk gọi là **`POST /api/v1/attendance/verify-face`** (thuộc Phân hệ 6 — `attendance/`, nơi sẽ ghép ca làm việc và ghi bản ghi bất biến `attendance_events` có khóa ngoại `verification_log_id`).
- Để tuân thủ **Single Responsibility (SRP)** và **Ranh giới Module (`TECH_RULES.md` Mục 1.1 & 2.1)**:
  1. **Phân hệ 4 (`BiometricService`)** chịu trách nhiệm **100% khâu xác thực Kiosk + đối sánh `pgvector` + ghi `face_verification_logs`** thông qua hàm export `verifyFaceFromKiosk(dto, kioskApiKey)`.
  2. **Phân hệ 6 (`AttendanceService`)** sẽ import `BiometricModule`, gọi `BiometricService.verifyFaceFromKiosk(...)` để lấy kết quả nhận diện đã xác thực, sau đó ghi `attendance_events` và đẩy job tính công ngày.
  3. Ngoài ra, trên `BiometricController` mở sẵn endpoint **`POST /api/v1/biometrics/verify-face`** (dành cho Kiosk/Admin kiểm thử độ nhạy nhận diện khuôn mặt độc lập mà không sinh bản ghi chấm công giả).

**Request Payload (`VerifyFaceDto` — `dto/verify-face.dto.ts`, khớp 100% `API_CONTRACT.md` Mục 5.2):**
```json
{
  "kioskId": "kiosk-uuid-123",
  "idempotencyKey": "unique-kiosk-event-uuid-999",
  "descriptor": [0.0123, -0.0456, 0.0891, "... mảng 512 số float ..."],
  "livenessPassed": true,
  "location": { "latitude": 21.0285, "longitude": 105.8542 }
}
```

**Các bước xử lý chuẩn trong `BiometricService.verifyFaceFromKiosk`:**

```mermaid
flowchart TD
    A["Kiosk gửi VerifyFaceDto + X-Kiosk-Key"] --> B["Xác thực Kiosk (active, deletedAt = null, khớp apiKeyHash)"]
    B -- "Sai khóa / bị khóa" --> E1["401 ERR_UNAUTHORIZED"]
    B -- "Hợp lệ" --> C{"Kiểm tra idempotencyKey trong face_verification_logs"}
    C -- "Đã tồn tại" --> E2["409 ERR_IDEMPOTENCY_DUPLICATE"]
    C -- "Mới" --> D{"livenessPassed === false?"}
    D -- "Thất bại" --> L1["Ghi log result = liveness_failed"] --> E3["400 ERR_FACE_LIVENESS_FAILED"]
    D -- "Đạt" --> F["Lấy faceMatchThreshold từ TenantService.getSettings"]
    F --> G["VectorHelper.findClosestEmployeeByFace (pgvector <=>)"]
    G --> H{"Tìm thấy & score >= threshold?"}
    H -- "Không khớp" --> L2["Ghi log result = no_match, cập nhật lastSeenAt"] --> E4["404 ERR_FACE_NOT_MATCHED"]
    H -- "Khớp" --> L3["Ghi log result = matched + employeeId, cập nhật lastSeenAt"] --> OK["Trả kết quả matched cho Attendance / Caller"]
```

> [!IMPORTANT]
> **Quy tắc Transaction cực kỳ quan trọng khi không khớp mặt:**
> Bảng `face_verification_logs` được thiết kế có enum `no_match` và `liveness_failed` để lưu bằng chứng chống gian lận. Vì vậy thao tác `INSERT INTO face_verification_logs` **bắt buộc được commit vào Database TRƯỚC KHI ném ngoại lệ** `ERR_FACE_NOT_MATCHED` (`404`) hoặc `ERR_FACE_LIVENESS_FAILED` (`400`) — tuyệt đối không bọc chung lệnh ném lỗi bên trong một `$transaction` sẽ bị rollback!

---

### LUỒNG B10 — API NỘI BỘ CHO CÁC PHÂN HỆ KHÁC

`BiometricModule` export `BiometricService` cung cấp các hàm chuẩn sau:

| Phương thức trong `BiometricService` | Phân hệ sử dụng | Mục đích |
| :--- | :--- | :--- |
| `verifyFaceFromKiosk(dto, rawKioskKey)` | `attendance` | Xác thực Kiosk, chạy `pgvector`, lưu `FaceVerificationLog` và trả `{ verificationLogId, tenantId, branchId, kioskId, employeeId, fullName, employeeCode, confidenceScore, occurredAt }` |
| `authenticateKiosk(kioskId, rawKioskKey)` | `attendance` | Dùng lại cho các API Kiosk khác ở Phân hệ 6: chấm công bằng mã PIN/QR dự phòng (`fallback-code`) và đồng bộ ngoại tuyến (`sync-offline-batch`) |
| `purgeEmployeeBiometrics(tenantId, employeeId, reason, actorId?)` | Nội bộ / Event nghỉ việc | Xóa vật lý mẫu mặt và ghi `biometric_deletion_logs` |

---

## 3. ÁNH XẠ VÀO CẤU TRÚC 7 FILE (`backend/src/modules/biometric/`)

Giữ nguyên 100% cấu trúc 7 file đã dựng, không phát sinh file thừa:

| File | Trách nhiệm |
| :--- | :--- |
| [`dto/enroll-face.dto.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/dto/enroll-face.dto.ts) | `GrantBiometricConsentDto` (B1), `EnrollFaceDto` (B2), `DeleteBiometricDto` (B4) |
| [`dto/pair-kiosk.dto.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/dto/pair-kiosk.dto.ts) | `CreatePairingTokenDto` (B5), `PairKioskDto` (B6), `UpdateKioskStatusDto`, `FilterKioskDto` (B8) |
| [`dto/verify-face.dto.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/dto/verify-face.dto.ts) | `VerifyFaceDto`, `GeoLocationDto` (B9 — dùng chung cho cả `attendance/verify-face`) |
| [`biometric.controller.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/biometric.controller.ts) | Các API `/api/v1/biometrics/...`: `POST /consents` (B1), `POST /enroll` (B2), `GET /employees/:employeeId` (B3), `DELETE /employees/:employeeId` (B4), `POST /verify-face` (B9 kiểm thử nhận diện) |
| [`kiosk.controller.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/kiosk.controller.ts) | Các API `/api/v1/kiosks/...`: `POST /pairing-tokens` (B5), `POST /pair` (B6), `POST /heartbeat` (B7), `GET /`, `PATCH /:kioskId/status`, `DELETE /:kioskId` (B8) |
| [`biometric.service.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/biometric.service.ts) | Toàn bộ logic B1–B10, gọi `VectorHelper`, `TenantService`, `EmployeeService`, `RedisService` |
| [`biometric.module.ts`](file:///D:/face-shift-system/backend/src/modules/biometric/biometric.module.ts) | Import `TenantModule`, `EmployeeModule`; khai báo 2 Controller + Service; **export `BiometricService`** |

---

## 4. ĐỐI CHIẾU VỚI DATABASE & TỐI ƯU HIỆU NĂNG `PGVECTOR`

### 4.1. Các điểm ĐÃ KHỚP hoàn toàn với `schema.prisma`
- Đầy đủ 6 bảng: `biometric_consents`, `biometric_deletion_logs`, `face_embedding_samples`, `kiosks`, `kiosk_pairing_tokens`, `face_verification_logs`.
- Cột `descriptor` kiểu `vector(512)` đã tương thích trực tiếp với `VectorHelper` trong `src/core/database/vector.helper.ts`.
- Kiểu `VerificationResult` (`matched`, `no_match`, `liveness_failed`) và `confidence_score Decimal(5,4)` khớp hoàn toàn với Luồng B9 (sẽ chuẩn hóa điểm tương đồng vào đoạn `[0, 1]` làm tròn 4 chữ số thập phân trước khi lưu).

### 4.2. Một tối ưu Database rất nên bổ sung khi triển khai Phân hệ 4 (HNSW Index)
Khi rà soát file `20261017151238_init/migration.sql`:
- Bảng `face_embedding_samples` hiện mới chỉ có B-tree index trên `tenant_id` (`face_embedding_samples_tenant_id_idx`), **chưa có chỉ mục tăng tốc vector HNSW** cho cột `descriptor`.
- **Đề xuất:** Tạo thêm 1 file migration SQL nhỏ (3 dòng lệnh chuẩn của `pgvector`, chạy an toàn trên cả Supabase và CI):
  ```sql
  CREATE INDEX IF NOT EXISTS "face_embedding_samples_descriptor_hnsw_idx"
  ON "face_embedding_samples"
  USING hnsw ("descriptor" vector_cosine_ops);
  ```
  Index này giúp truy vấn `ORDER BY descriptor <=> $vector ASC LIMIT 1` đạt tốc độ vài mili-giây ngay cả khi hệ thống tăng lên hàng chục nghìn mẫu khuôn mặt.

---

## 5. PHÂN TÍCH CHUYÊN SÂU CÁC TRƯỜNG HỢP BIÊN & LỖ HỔNG LOGIC THỰC TẾ (EDGE CASES & ANTI-FRAUD)

Dưới đây là toàn bộ 8 kịch bản gian lận và trường hợp biên thực tế đã được phân tích để khóa chặt luồng nghiệp vụ giữa **Phân hệ 4 (`biometric`)**, **Phân hệ 5 (`shift`)** và **Phân hệ 6 (`attendance`)**:

### Kịch bản 1 — Một người đăng ký mặt vào 2 tài khoản trong cùng công ty (Chấm công hộ / Buddy Punching)
- **Lỗ hổng nếu không chặn:** Nhân viên A lén gắn mặt mình vào hồ sơ của Nhân viên B. Sáng đến công ty A đứng trước Kiosk quẹt mặt, hệ thống có thể chấm công cho B dù B đang ngủ ở nhà.
- **Cơ chế khóa 2 tầng:**
  1. Khóa quyền `POST /biometrics/enroll` chỉ dành cho `owner` và `manager` chi nhánh (cấm `staff` tự đăng ký).
  2. Quét trùng `pgvector` trên toàn bộ nhân sự khác trong cùng `tenantId` trước khi lưu: hễ `score >= faceMatchThreshold` (`0.85`) là chặn cứng `409 ERR_CONFLICT`.
  *(Lưu ý: Nếu 1 người làm việc ở 2 công ty — 2 `tenantId` khác nhau — thì hoàn toàn hợp lệ và không bị chặn do truy vấn cô lập theo `tenantId`).*

### Kịch bản 2 — Ghép mặt 2 người khác nhau vào 3 góc chụp của cùng 1 hồ sơ (Split-Angle Fraud / Người đi ngang qua cam)
- **Lỗ hổng tinh vi:** Hồ sơ Nhân viên A có 3 góc mặt: góc `front` là mặt của A, nhưng góc `left_45` lại chụp mặt của bạn thân C (hoặc vô tình bắt nhầm người đứng sau lưng lúc chụp mẫu). Khi đó A nhìn thẳng cũng chấm công được cho A, mà C đến nghiêng mặt 45° cũng chấm công hộ được cho A!
- **Cơ chế khóa (Self-Consistency Check):** Khi thêm góc mới cho nhân viên đã có mẫu gốc (cùng `modelVersion`), mẫu mới bắt buộc đạt độ tương đồng tối thiểu **`>= 0.65`** so với mẫu hiện có của chính nhân viên đó (vì cùng 1 người nghiêng 30°–45° vẫn đạt `0.70–0.95`, còn khác người chỉ đạt `0.10–0.50`).

### Kịch bản 3 — Nhân viên ngồi ở nhà mở Web lên tự chấm công (Remote Spoofing)
- **Cơ chế khóa 3 lớp:**
  1. **Tách biệt giao diện & khóa xác thực (`X-Kiosk-Key`):** Tài khoản nhân viên (`staff`) đăng nhập ở nhà chỉ mở được cổng thông tin cá nhân (xem ca, xin nghỉ, xem lương), không có `X-Kiosk-Key` (`ksk_...`) lưu cục bộ trên máy tính/máy tính bảng đặt tại quầy lễ tân công ty ➔ mọi request chấm công không có `X-Kiosk-Key` bị chặn `401`.
  2. **Rào địa lý GPS (`Geofencing` ở Phân hệ 6 `attendance`):** Đối chiếu tọa độ `location` gửi lên với `branch.coordinates` theo công thức Haversine (ví dụ bán kính tối đa `100m`).
  3. **Đồng hồ Zero-Trust (`nowUtc()`):** Mọi thời điểm quẹt mặt đều lấy theo giờ Server, nhân viên chỉnh lùi đồng hồ máy tính cũng vô tác dụng.

### Kịch bản 4 — Hai anh em sinh đôi hoặc 2 đồng nghiệp có khuôn mặt quá giống nhau (Ambiguous Top-2 Margin)
- **Lỗ hổng nếu chỉ lấy `LIMIT 1`:** Giả sử Nhân viên A khớp `0.881`, Nhân viên B (anh em sinh đôi / người rất giống) khớp `0.875` — cả hai đều vượt ngưỡng `0.85`. Nếu chỉ lấy `LIMIT 1` sẽ rất dễ nhận nhầm công giữa A và B khi ánh sáng thay đổi nhẹ.
- **Cơ chế khóa (Top-2 Margin Check):** Truy vấn 2 nhân sự khác nhau có điểm cao nhất trong công ty (`DISTINCT ON` / `GROUP BY employee_id` lấy Top 2):
  - Nếu cả người thứ 1 và người thứ 2 đều `>= faceMatchThreshold` **VÀ** khoảng cách chênh lệch giữa hai người quá hẹp (`score_top1 - score_top2 < 0.03`) ➔ hệ thống coi là **nhận diện mơ hồ (ambiguous)**, từ chối tự động khớp mù (`404 ERR_FACE_NOT_MATCHED`) để Kiosk chuyển sang xác nhận bằng mã PIN/QR dự phòng của đúng cá nhân đó!

### Kịch bản 5 — Nhân viên Chi nhánh Hà Nội đứng quẹt mặt ở Kiosk Chi nhánh TP.HCM (Cross-Branch & Mượn nhân sự)
- **Tình huống thực tế:** Bình thường nhân viên Chi nhánh A không được chấm công ở Chi nhánh B. **Tuy nhiên**, hệ thống có nghiệp vụ **Mượn nhân sự liên chi nhánh (`BranchSupportRequest` ở Phân hệ 5)** — hôm đó nhân viên A được điều sang làm ca hỗ trợ tại Chi nhánh B!
- **Cơ chế xử lý chuẩn:**
  - `BiometricService.verifyFaceFromKiosk` tìm trong toàn công ty (`tenantId`) và trả về cả **`branchId` (chi nhánh đặt Kiosk)** lẫn **`employeeHomeBranchId` (chi nhánh gốc của nhân viên)**.
  - Sang **Phân hệ 6 (`AttendanceService`)**: Kiểm tra hôm nay nhân viên có ca làm việc (`Shift`) được phân công tại đúng `kiosk.branchId` hay không. Có ca (dù là ca gốc hay ca hỗ trợ liên chi nhánh) ➔ cho chấm công; không có ca tại chi nhánh đó ➔ chặn chấm công nhầm chi nhánh!

### Kịch bản 6 — Đứng nhìn màn hình lâu bị Kiosk quẹt đúp 2 lần cách nhau vài giây (Double-Punch)
- **Lỗ hổng nếu không chặn:** Lúc `07:59:00` nhân viên đưa mặt vào ➔ hệ thống ghi `Check-in`. Nhân viên đứng nán lại đọc thông báo tới `07:59:05` máy quét tiếp lượt 2 ➔ nếu không có khoảng lặng, hệ thống tưởng nhân viên `Check-out` ra về sau 5 giây làm việc!
- **Cơ chế khóa 2 đầu:**
  1. **Đầu Giao diện Kiosk:** Cooldown 4–5 giây + yêu cầu rời khung hình trước khi quét người tiếp theo.
  2. **Đầu Backend Phân hệ 6 (`AttendanceService`):** Khóa chống dập đúp trên Redis (`attendance:cooldown:{employeeId}`, ví dụ **60 giây**): trong vòng 60 giây sau một lượt chấm công thành công, nếu cùng nhân viên đó quẹt lại thì trả về thông tin lượt vừa chấm chứ không sinh bản ghi Check-out giả.

### Kịch bản 7 — Đổi / Nâng cấp mô hình AI trích xuất mặt (`modelVersion` Mismatch)
- **Lỗ hổng toán học:** Vector 512 chiều của mô hình `faceapi_resnet34_512` (Web) và mô hình `mobilefacenet_v1` nằm ở 2 không gian tọa độ khác nhau, không thể đem tính tích vô hướng chéo với nhau.
- **Cơ chế khóa:** Khi Kiosk gửi kèm `modelVersion` trong `VerifyFaceDto`, `VectorHelper` chỉ lọc các mẫu `f.model_version = :modelVersion` để so sánh đúng không gian vector.

### Kịch bản 8 — Nhân viên nghỉ việc (`terminated`) nhưng mẫu mặt chưa được xóa
- **Hiện trạng & Khóa bảo vệ:**
  1. Ngay lập tức khi `employee.status` chuyển sang `suspended` hoặc `terminated`, câu truy vấn `pgvector` (`AND e.status IN ('active', 'probation')`) đã **tự động loại bỏ nhân viên đó khỏi kết quả nhận diện** (không thể quẹt mặt được nữa).
  2. Đồng thời cần đảm bảo xóa vật lý vector khỏi `face_embedding_samples` theo chuẩn GDPR khi hoàn tất thủ tục nghỉ việc / lưu trữ hồ sơ.

---

## 6. TRẠNG THÁI TRIỂN KHAI HIỆN TẠI TRONG CODE PHÂN HỆ 4

| Hạng mục trong đặc tả | Trạng thái Code hiện tại | Ghi chú |
| :--- | :---: | :--- |
| Luồng B1, B3, B4, B5, B6, B7, B8 + HNSW Index `pgvector` | **✅ Đã code & test xong** | Đã chạy thực tế trên Supabase + Upstash |
| **Siết quyền B2 (`enroll` chỉ cho `owner`/`manager`)** | **✅ Đã code & test xong** | Chặn `staff` tự gọi API đăng ký mặt (`403`) |
| **Chống trùng khuôn mặt sang nhân viên khác (Kịch bản 1)** | **✅ Đã code & test xong** | Quét trùng `pgvector` trong `VectorHelper` + `BiometricService.enrollFace` (`409`) |
| **Kiểm tra đồng nhất các góc mặt cùng 1 người (Kịch bản 2)** | **✅ Đã code & test xong** | Yêu cầu `score >= 0.65` với mẫu gốc cùng nhân viên (`400`) |
| **Kiểm tra chênh lệch Top-2 sinh đôi / mặt giống nhau (Kịch bản 4)** | **✅ Đã code & test xong** | Yêu cầu `top1 - top2 >= 0.03` bằng HNSW scan (`LIMIT 10`) |
| **Lọc đúng `modelVersion` khi so khớp (Kịch bản 7)** | **✅ Đã code & test xong** | Bổ sung `modelVersion` vào `VerifyFaceDto` & `VectorHelper` |
| Kịch bản 3 (GPS Geofencing), Kịch bản 5 (Ca liên chi nhánh), Kịch bản 6 (Cooldown 60s Check-in/out) | **📌 Sẽ code ở Phân hệ 6 (`attendance/`)** | Thuộc đúng trách nhiệm của Engine Chấm công |

