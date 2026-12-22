-- Phân hệ 7 (Leave) & Phân hệ 6 (Attendance) — quyết định D1, D2, D6 trong docs/LEAVE_MODULE.md Mục 6.2
-- Chỉ thêm, không xóa/sửa dữ liệu cũ.

ALTER TYPE "leave_status" ADD VALUE IF NOT EXISTS 'cancelled';
ALTER TYPE "attendance_method" ADD VALUE IF NOT EXISTS 'manual';

ALTER TABLE "leave_requests"
  ADD COLUMN "review_note" VARCHAR(500),
  ADD COLUMN "reviewed_at" TIMESTAMPTZ(6);
