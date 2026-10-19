# HIẾN PHÁP PHÁT TRIỂN HỆ THỐNG (ENGINEERING & ARCHITECTURE STANDARDS)
# DỰ ÁN: SAAS CHẤM CÔNG NHẬN DIỆN KHUÔN MẶT & XOAY CA LINH HOẠT
# CÔNG NGHỆ: NESTJS (TYPESCRIPT) + PRISMA + POSTGRESQL (PGVECTOR) + REDIS BULLMQ

> [!IMPORTANT]
> Mọi đoạn mã trong dự án BẮT BUỘC tuân thủ tài liệu này. Không tự ý tạo thêm layer trung gian vô bổ, không viết code spaghetti, và bảo đảm an toàn dữ liệu tuyệt đối cho mô hình Đa khách thuê (Multi-Tenancy).

---

## 1. NGUYÊN TẮC THIẾT KẾ PHẦN MỀM CỐT LÕI (SOLID & CLEAN CODE)

### 1.1. S.O.L.I.D Thực Chiến
- **S - Single Responsibility (SRP):** Tách bạch rõ 3 khâu: Ghi nhận sự kiện (`AttendanceEventService`), Xử lý tính toán công (`AttendanceSummaryService`), và Phát thông báo (`NotificationGateway`). Không tạo God-Service.
- **O - Open/Closed (OCP):** Dùng **Strategy Pattern** cho các phương thức chấm công (`face_id`, `qr_fallback`, `pin_fallback`). Thêm phương thức mới bằng cách tạo class triển khai `IVerificationStrategy`, cấm dùng chuỗi `switch-case` dài trong Controller.
- **L - Liskov Substitution (LSP):** Mọi biến thể ca (ca chuẩn, ca gãy, ca qua đêm `is_overnight = true`) đều phải tính toán được thời lượng hợp lệ qua giao diện chung, không ném exception bất ngờ làm gãy tiến trình tổng kết ngày.
- **I - Interface Segregation (ISP):** Tách nhỏ interface theo ngữ cảnh: `IEmployeeIdentity` (hiển thị), `IBiometricSubject` (nhận diện mặt), `IPayrollSubject` (tính lương). Không tạo interface khổng lồ.
- **D - Dependency Inversion (DIP):** Tầng nghiệp vụ không phụ thuộc trực tiếp vào SDK bên thứ ba (MinIO, S3, Redis). Luôn inject qua Token/Interface trừu tượng (`STORAGE_PROVIDER`).

### 1.2. KISS & YAGNI (Tối Giản, Chống Vẽ Voi)
- **KISS (Keep It Simple, Stupid):** Ưu tiên logic phẳng, dễ đọc. Nếu chỉ là CRUD đơn giản: `Controller` ➔ `Service` ➔ `Prisma`. Tuyệt đối **CẤM** tự ý đẻ thêm các lớp trung gian vô bổ (`Facade`, `Proxy`, `Adapter`, `Manager`) khi chưa có nghiệp vụ phức tạp.
- **YAGNI (You Aren't Gonna Need It):** Chỉ viết code phục vụ đúng yêu cầu hiện tại. Không tự ý viết hàm "đề phòng tương lai cần dùng".
- **DRY (Don't Repeat Yourself) có chọn lọc:** Gom các logic tính toán dùng chung (giờ trễ, format thời gian) vào `utils/`. Tuy nhiên, 2 đoạn code ở 2 module độc lập thì không ép buộc phải gộp nếu chúng có vòng đời phát triển khác nhau.

---

## 2. QUY CHUẨN KIẾN TRÚC MODULAR MONOLITH

1. **Ranh giới Module nghiêm ngặt (Strict Boundaries):**
   - Mỗi module trong `src/modules/` là một domain độc lập.
   - **Quy tắc vàng:** Module A **KHÔNG ĐƯỢC** gọi trực tiếp Prisma Model của Module B. Module A phải import `ModuleBModule` và inject `ModuleBService`.
2. **Cấm tuyệt đối Circular Dependency (Phụ thuộc vòng):**
   - Không để Module A import Module B rồi Module B import ngược lại Module A. Dùng Event (`EventEmitter`) hoặc Hàng đợi (`BullMQ`) để giao tiếp bất đồng bộ.
3. **Phân tách Đọc và Ghi (CQS - Command Query Separation):**
   - **Hàm Đọc (Query):** Chỉ lấy dữ liệu ra xem, cấm gây side-effect (không sửa DB, không đổi trạng thái).
   - **Hàm Ghi (Command):** Làm thay đổi dữ liệu, bắt buộc phải bọc trong Transaction.

---

## 3. AN TOÀN ĐA KHÁCH THUÊ & BẢO MẬT DOANH NGHIỆP (SECURITY & ZERO-TRUST)

1. **Cô lập Tenant tuyệt đối:**
   - **CẤM** nhận `tenant_id` từ Client (Body/Query). Luôn trích xuất từ Token qua `@CurrentTenant()`.
   - **Mọi câu lệnh truy vấn Prisma** bắt buộc phải chứa: `where: { tenant_id: currentTenantId, ... }`.
2. **Zero-Trust Client (Không tin tưởng Client):**
   - **Thời gian chấm công:** Bắt buộc lấy thời gian thực từ Server Clock (`new Date()` trên server), tuyệt đối không dùng timestamp từ điện thoại gửi lên để chống nhân viên chỉnh giờ gian lận.
3. **Nguyên tắc Đặc quyền tối thiểu (Principle of Least Privilege):**
   - Kiosk Tablet chỉ được cấp token hạn chế: chỉ được gọi API `verify-face` và `ping-heartbeat`, cấm xem danh sách nhân viên hay bảng lương.
   - Phân quyền nghiêm ngặt theo Chi nhánh qua `@Roles(BranchRole.OWNER, BranchRole.MANAGER)`.
4. **Fail-Closed (Mặc định là Chặn):**
   - Khi có lỗi bất thường về phân quyền hoặc timeout kết nối, hệ thống mặc định từ chối truy cập (Deny by default).

---

## 4. QUẢN TRỊ DỮ LIỆU, TRANSACTION & CONCURRENCY

1. **Bất biến sự kiện chấm công (Append-Only):**
   - Bảng `attendance_events` chỉ được `INSERT`. **CẤM `UPDATE` hoặc `DELETE` bản ghi gốc.** Mọi sửa đổi công phải ghi vào bảng `attendance_adjustments`.
2. **Xóa mềm (Soft Delete):**
   - Nhân viên nghỉ việc, Chi nhánh đóng cửa, Ca làm bị hủy ➔ Chỉ cập nhật `deleted_at = NOW()`. **CẤM xóa vật lý (Hard Delete)** để bảo vệ tính toàn vẹn của lịch sử tính lương và báo cáo thuế.
3. **Chống trùng lặp (Idempotency):**
   - Mọi request chấm công bắt buộc có `idempotency_key` (UUID do thiết bị sinh ra). Chặn trùng ở tầng Database bằng `UNIQUE (idempotency_key)`.
4. **Kiểm soát Tranh chấp (PostgreSQL Advisory Locks):**
   - Khi xếp ca có giới hạn số lượng (`max_employees`), bắt buộc dùng Transaction và PostgreSQL Advisory Lock (`pg_advisory_xact_lock(shift_id)`) để chống hiện tượng tranh chấp slot cùng 1 thời điểm (Race Condition).

---

## 5. CHUẨN MỰC LẬP TRÌNH & VẬN HÀNH

1. **100% Type-Safe (Tuyệt đối cấm kiểu `any`):**
   - Bắt buộc khai báo kiểu rõ ràng cho mọi DTO, Entity và Return Type.
2. **Fail-Fast (Validate tại cửa ngõ):**
   - Dùng `class-validator` chặn dữ liệu rác ngay tại Controller trước khi chạm vào Service.
3. **Stateless Backend:**
   - Không lưu session người dùng trong RAM của server. Toàn bộ session lưu ở Redis và JWT để sẵn sàng scale nhiều container NestJS phía sau Nginx.
4. **Timezone-Aware:**
   - Database lưu UTC. Mọi phép tính toán ca, công, đi trễ phải convert theo múi giờ chi nhánh (`Branch.timezone`, mặc định `Asia/Ho_Chi_Minh`).
