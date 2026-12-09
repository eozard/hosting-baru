-- ============================================================================
-- MIGRASI FITUR PENDAFTARAN (email verification, password sendiri, tanggal masuk)
-- ============================================================================
-- JALANKAN MANUAL di Supabase → SQL Editor → New query → Paste → Run.
-- Aplikasi TIDAK menjalankan file ini otomatis ke database.
-- Aman dijalankan berulang (IF NOT EXISTS).

ALTER TABLE pendaftar
  ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255),
  ADD COLUMN IF NOT EXISTS verification_code VARCHAR(6),
  ADD COLUMN IF NOT EXISTS verification_expires_at TIMESTAMP(0),
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP(0),
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tanggal_masuk DATE,
  ADD COLUMN IF NOT EXISTS acceptance_sent_at TIMESTAMP(0);

CREATE INDEX IF NOT EXISTS idx_pendaftar_verified_at ON pendaftar (verified_at);

-- Catatan:
--  * password_hash = hash bcrypt password yang dibuat pendaftar sendiri.
--  * verification_code = kode 6 digit untuk verifikasi email (berlaku 15 menit).
--  * verified_at diisi setelah kode benar; admin hanya memverifikasi data & menentukan divisi.
--  * tanggal_masuk diisi admin saat menetapkan divisi.
--  * acceptance_sent_at dicatat saat tombol Acceptance Letter ditekan.
