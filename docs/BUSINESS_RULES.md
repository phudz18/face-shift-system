# QUY CHUẨN NGHIỆP VỤ CHẤM CÔNG & XOAY CA LINH HOẠT (BUSINESS DOMAIN RULES)
# DỰ ÁN: NỀN TẢNG SAAS CHẤM CÔNG SINH TRẮC HỌC VÀ QUẢN LÝ CA XOAY

> [!IMPORTANT]
> Tài liệu này định nghĩa chính xác các quy tắc tính toán nghiệp vụ cốt lõi của hệ thống. Mọi trợ lý AI và lập trình viên khi cài đặt logic tính công, xếp ca, tính lương BẮT BUỘC phải đối chiếu với tài liệu này để tránh sai lệch công của người lao động.

---

## 1. PHÂN HỆ TỔ CHỨC & ĐA DOANH NGHIỆP (ORGANIZATION & SAAS)

1. **Cấu trúc Tổ chức Phân cấp:**
   - `Tenant` (Doanh nghiệp độc lập) ➔ `Branches` (Các chi nhánh/văn phòng) ➔ `Departments` (Phòng ban trực thuộc chi nhánh).
   - Mỗi chi nhánh có một múi giờ riêng (`timezone`, mặc định `Asia/Ho_Chi_Minh`) và ngày nghỉ hàng tuần cố định (`weekly_off_days`, mảng JSON `[0, 6]` tương ứng Chủ Nhật và Thứ Bảy).
2. **Cấu hình Động theo Tenant (`tenant_settings`):**
   - `face_match_threshold`: Ngưỡng độ tin cậy tối thiểu để công nhận 2 khuôn mặt khớp nhau (mặc định: `0.85`, tức 85%).
   - `max_face_retries`: Số lần Kiosk cho phép thử quẹt mặt lại trước khi chuyển sang nhập mã PIN hoặc QR dự phòng (mặc định: `3` lần).
   - `availability_cutoff_day` & `availability_cutoff_time`: Thời hạn chốt nộp lịch rảnh hàng tuần (mặc định: Thứ 7 lúc 12:00 trưa).

---

## 2. PHÂN HỆ QUẢN LÝ CA & XOAY CA LINH HOẠT (SHIFTS & SCHEDULING)

### 2.1. Phân loại Khung Ca (Shift Templates)
- `start_time` & `end_time`: Giờ bắt đầu và kết thúc ca (ví dụ: `08:00` - `12:00`).
- `break_duration_minutes`: Thời gian nghỉ giữa ca (ví dụ: nghỉ 60 phút, không tính lương).
- `allow_late_minutes`: Số phút cho phép nhân viên đến trễ mà không bị phạt (Grace Period, ví dụ: 5 phút).
- `allow_early_leave_minutes`: Số phút cho phép về sớm mà không bị phạt (ví dụ: 5 phút).
- `max_employees`: Số lượng nhân sự tối đa cho ca này (nếu `NULL` là không giới hạn).

### 2.2. Quy tắc Xử lý Ca qua đêm (`is_overnight = true`)
- **Định nghĩa:** Ca bắt đầu vào ngày hôm nay nhưng kết thúc vào ngày hôm sau (Ví dụ: `22:00` hôm nay đến `06:00` sáng mai).
- **Quy tắc ngày hạch toán (Business Date):**
  - Mọi sự kiện quẹt thẻ (Check-in lúc 21:55 hôm nay, Check-out lúc 06:05 sáng mai) đều được hạch toán vào **ngày bắt đầu ca**.
  - Bảng tổng hợp công ngày (`daily_attendance_summaries`) ghi nhận ngày công là ngày bắt đầu ca, không bị chẻ đôi thành 2 ngày riêng biệt.

### 2.3. Quy trình Đăng ký Lịch Rảnh (Employee Availabilities)
1. **Chu kỳ tuần:** Đầu tuần/tháng, nhân viên mở Cổng thông tin Web Nhân viên chọn các khung giờ có thể đi làm trong tuần kế tiếp.
2. **Khóa lịch (Cut-off Gate):**
   - Vượt quá mốc `availability_cutoff_day` và `availability_cutoff_time` của Tenant ➔ Hệ thống tự động khóa không cho nhân viên tạo mới hoặc sửa lịch rảnh.
   - API trả về lỗi: `ERR_CUTOFF_TIME_PASSED`.

### 2.4. Thuật toán Xếp ca Tự động & Thủ công (Scheduling Engine)
- **Hard Constraints (Ràng buộc cứng - Bắt buộc tuân thủ):**
  - **Chống trùng ca (No Overlap):** Một nhân viên không thể được xếp vào 2 ca có khung giờ giao nhau trong cùng một ngày.
  - **Khoảng nghỉ tối thiểu (Minimum Rest Period):** Giữa thời điểm kết thúc ca trước và bắt đầu ca kế tiếp của cùng 1 nhân viên phải cách nhau tối thiểu **8 tiếng** (chống kiệt sức lao động).
  - **Trạng thái hợp lệ:** Chỉ xếp ca cho nhân viên có `employee.status IN ('active', 'probation')`.
- **Soft Constraints (Ràng buộc mềm - Tối ưu công bằng):**
  - Ưu tiên xếp ca theo lịch rảnh đã đăng ký (`is_available = true`).
  - Phân bổ số giờ làm việc đều giữa các nhân sự (Round-Robin Fairness).

### 2.5. Quy trình Đổi ca (Shift Swap Workflow)
1. Nhân viên A gửi yêu cầu đổi ca (`shift_id_A`) cho Nhân viên B (`shift_id_B` hoặc nhận thay ca rỗng).
2. Nhân viên B nhấn "Đồng ý" trên Cổng thông tin Web Nhân viên (chuyển sang `peer_approved`).
3. Quản lý ca (Manager/Owner) nhấn "Duyệt" trên Web Admin (chuyển sang `approved`).
4. Hệ thống thực thi giao dịch hoán đổi nguyên tử trong `prisma.$transaction()`.

---

## 3. PHÂN HỆ SINH TRẮC HỌC & NHẬN DIỆN KHUÔN MẶT (BIOMETRICS)

1. **Tuân thủ Quyền riêng tư & Pháp lý (GDPR & Nghị định 13/NĐ-CP):**
   - Phải có bản ghi đồng thuận (`biometric_consents`) trước khi thu thập mẫu mặt.
   - Khi nhân viên nghỉ việc hoặc yêu cầu xóa dữ liệu, hệ thống xóa vật lý các vector mẫu mặt và ghi log vào `biometric_deletion_logs`.
2. **Quy trình Nhận diện Edge AI kết hợp pgvector:**
   - **Edge AI trên Trình duyệt Web Kiosk (ReactJS):** Camera bắt mặt ➔ AI kiểm tra cử động thực (chớp mắt, xoay đầu để chống ảnh in/video giả) ➔ Mô hình trích xuất đặc trưng xuất vector 512 chiều (`Float32Array`).
   - **Gửi Vector:** Thiết bị gửi mảng vector kèm `kiosk_id` và `idempotency_key` lên Backend.
   - **So khớp pgvector trên PostgreSQL:**
     ```sql
     SELECT employee_id, (1 - (descriptor <=> :vector::vector)) AS score
     FROM face_embedding_samples
     WHERE tenant_id = :tenant_id
     ORDER BY descriptor <=> :vector::vector ASC
     LIMIT 1;
     ```
   - Nếu `score >= face_match_threshold` ➔ Nhận diện thành công. Ngược lại ➔ Báo `no_match`.
3. **Cơ chế Chống Dò Mã PIN Dự Phòng (Anti-Brute Force):**
   - Nếu nhập sai mã PIN dự phòng tại Kiosk quá **5 lần liên tiếp trong 1 phút**, Kiosk tự động khóa chức năng nhập PIN trong vòng **5 phút**.

---

## 4. PHÂN HỆ CHẤM CÔNG & TỔNG HỢP CÔNG (ATTENDANCE ENGINE)

1. **Quy tắc Thời gian Thực (Server-Authoritative Timestamp):**
   - Thời gian chấm công hợp lệ **bắt buộc lấy theo giờ của Server**, không tin cậy thời gian từ thiết bị client gửi lên.
2. **Hỗ trợ Mất Mạng (Offline-First Kiosk Sync):**
   - Khi Kiosk mất kết nối Internet, sự kiện chấm công được lưu tạm vào SQLite trên máy Kiosk kèm `device_sequence` và `idempotency_key`.
   - Khi có mạng trở lại, Kiosk gửi gói đồng bộ theo lô (`sync-offline-batch`). Backend kiểm tra tính trùng lặp qua `idempotency_key` và ghi nhận đầy đủ.
3. **Quy tắc Ghép Ca Chấm Công:**
   - `Check-in sớm`: Được phép check-in trước giờ ca tối đa 30-60 phút.
   - `Check-in trễ`: Nếu `giờ vào > start_time + allow_late_minutes` ➔ Ghi nhận số phút đi trễ (`late_minutes`).
   - `Check-out sớm`: Nếu `giờ ra < end_time - allow_early_leave_minutes` ➔ Ghi nhận số phút về sớm (`early_leave_minutes`).
4. **Công thức Tính Tổng Hợp Ngày (`daily_attendance_summaries`):**
   $$\text{Thời gian làm việc thực tế} = (\text{CheckOut} - \text{CheckIn}) - \text{Thời gian nghỉ giữa ca}$$
   - Vượt quá thời lượng ca chuẩn ➔ Ghi nhận làm thêm giờ (`overtime_hours`).
   - Trạng thái ngày công (`status`): `present`, `late`, `absent`, `leave`, `holiday`.

---

## 5. PHÂN HỆ NGHỈ PHÉP & TÍNH LƯƠNG (LEAVE & PAYROLL BASICS)

1. **Trừ Phép Tự Động:**
   - Khi đơn nghỉ phép `annual` được duyệt (`approved`), hệ thống tự trừ `duration_days` vào `remaining_days` trong `employee_leave_balances`.
2. **Khóa Kỳ Công & Lương (Period Lock):**
   - Khi bảng lương (`payroll_records`) chuyển sang trạng thái `locked`, toàn bộ dữ liệu chấm công và phép trong kỳ đó sẽ bị **ĐÓNG BĂNG**. Cấm mọi thao tác thêm, sửa, xóa.
