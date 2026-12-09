/*
 * ============================================================================
 * ROUTES: PENDAFTARAN (PUBLIK + ADMIN) - MySQL Version
 * ============================================================================
 * File PDF pendaftar disimpan di disk lokal (folder server/uploads/pendaftaran/),
 * bukan di Supabase Storage.
 *
 * ENDPOINT:
 * - POST   /api/pendaftaran                  Submit pendaftar + 3 file PDF
 * - GET    /api/pendaftaran                  List pendaftar (admin)
 * - PUT    /api/pendaftaran/:id              Update assigned_divisi (admin)
 * - DELETE /api/pendaftaran/:id              Hapus pendaftar + file (admin)
 * - GET    /api/pendaftaran/file/:id/:type   Stream file PDF (untuk inline preview)
 * - GET    /api/pendaftaran/file-url/:id/:type Direct public URL
 * ============================================================================
 */

import express from "express";
import multer from "multer";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pool } from "../config/db.js";
import { sendMail, isMailConfigured } from "../config/mailer.js";
import {
  uploadFile,
  deleteFile,
  getPublicUrl,
  BUCKET_NAME,
  getAbsolutePath,
} from "../config/storage.js";

const router = express.Router();

const DIVISI_OPTIONS = [
  "Networking",
  "Software Engineer",
  "Multimedia",
  "Artificial Intelligence",
  "Data Analyst",
];

const JWT_SECRET = () =>
  process.env.JWT_SECRET ||
  process.env.JWT_SECRET_ADMIN_PENDAFTARAN ||
  "your-super-secret-jwt-key-min-32-characters-long-here";

// Nama/NIM hanya boleh huruf, angka, spasi, dan tanda baca tertentu.
const NAMA_DIZINKAN = /^[\p{L}\p{N}\s.'\-]+$/u;
const NIM_DIZINKAN = /^[\p{L}\p{N}\-./]+$/u;
const buatKodeVerifikasi = () => String(crypto.randomInt(100000, 1000000));
const expired15Menit = () =>
  new Date(Date.now() + 15 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");

// Timestamp di DB disimpan sebagai string UTC ("YYYY-MM-DD HH:mm:ss").
// new Date("... HH:mm:ss") mengira itu waktu lokal (WIB) → maju 7 jam.
// Paksa parsing sebagai UTC supaya perbandingan masa berlaku benar.
const parseWaktuUTC = (nilai) => {
  if (!nilai) return null;
  const teks = String(nilai).trim().replace(" ", "T");
  return new Date(teks.endsWith("Z") ? teks : `${teks}Z`);
};

// Kode untuk email yang BELUM terdaftar disimpan sementara di memory.
// Saat pendaftaran dikirim, kode/status ini dipindah ke tabel pendaftar.
const kodeSementara = new Map();
const emailDihapus = new Set(); // email yang pernah dihapus admin → verifikasi ulang
const kunciEmail = (email) => String(email || "").trim().toLowerCase();
const kirimKodeVerifikasi = (email, kode) =>
  sendMail({
    to: email,
    subject: "Kode Verifikasi Pendaftaran PKL BPTI",
    text: `Kode verifikasi pendaftaran Anda: ${kode}\nBerlaku selama 15 menit.`,
    html: `<div style="font-family:Arial,sans-serif;line-height:1.6">
      <h2>Verifikasi Email Pendaftaran PKL BPTI</h2>
      <p>Masukkan kode 6 digit berikut pada halaman pendaftaran:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:6px">${kode}</p>
      <p>Kode berlaku selama 15 menit. Jika ini bukan Anda, abaikan email ini.</p>
    </div>`,
  });

/**
 * Kirim Acceptance Letter ke pendaftar yang sudah mendapat divisi.
 * Dipakai otomatis saat admin menetapkan divisi dan oleh tombol kirim ulang.
 */
const kirimSuratPenerimaan = async (pendaftarId) => {
  const [rows] = await pool.query(
    "SELECT nama, email, divisi_assigned, tanggal_masuk FROM pendaftar WHERE id = ? LIMIT 1",
    [pendaftarId],
  );
  if (rows.length === 0) {
    return { ok: false, message: "Pendaftar tidak ditemukan" };
  }
  const p = rows[0];
  if (!p.divisi_assigned) {
    return { ok: false, message: "Pendaftar belum mendapat divisi" };
  }

  const tanggal = p.tanggal_masuk
    ? new Date(p.tanggal_masuk).toLocaleDateString("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "akan diumumkan";

  const kirim = await sendMail({
    to: p.email,
    subject: "Acceptance Letter for Internship Student at PKL BPTI",
    text: `Yth. ${p.nama},\n\nSelamat! Anda diterima sebagai peserta PKL BPTI pada divisi ${p.divisi_assigned}.\nTanggal masuk: ${tanggal}.\n\nSalam,\nPanitia PKL BPTI`,
    html: `<div style="font-family:Arial,sans-serif;line-height:1.7">
      <h2>Acceptance Letter for Internship Student at PKL BPTI</h2>
      <p>Yth. <strong>${p.nama}</strong>,</p>
      <p>Selamat! Anda diterima sebagai peserta PKL BPTI pada divisi <strong>${p.divisi_assigned}</strong>.</p>
      <p>Tanggal masuk: <strong>${tanggal}</strong>.</p>
      <p>Silakan hadir sesuai jadwal dan menghubungi admin jika ada pertanyaan.</p>
      <p>Salam,<br/>Panitia PKL BPTI</p>
    </div>`,
  });

  if (!kirim.ok) {
    return {
      ok: false,
      skipped: Boolean(kirim.skipped),
      message: kirim.skipped
        ? "Email belum dikonfigurasi — surat tidak dikirim (mode uji lokal)"
        : `Email gagal dikirim: ${kirim.message}`,
    };
  }

  await pool.query(
    "UPDATE pendaftar SET acceptance_sent_at = NOW() WHERE id = ?",
    [pendaftarId],
  );
  return { ok: true, message: `Acceptance Letter terkirim ke ${p.email}` };
};

const verifyAdminPendaftaran = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res
      .status(401)
      .json({ success: false, message: "Token tidak ditemukan" });
  }
  const token = authHeader.substring(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET());
    if (decoded.type !== "admin_pendaftaran") {
      return res
        .status(403)
        .json({ success: false, message: "Token bukan admin pendaftaran" });
    }
    req.admin = decoded;
    next();
  } catch (err) {
    return res
      .status(401)
      .json({ success: false, message: "Token tidak valid" });
  }
};

// Pakai memory storage supaya bisa dapat buffer untuk tulis ke disk
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === "application/pdf") {
      cb(null, true);
    } else {
      cb(new Error("File harus berformat PDF"), false);
    }
  },
});

/**
 * Bangun object pendaftar dengan URL untuk file.
 */
const buildPendaftarResponse = (p, files = [], includeDevCode = false) => {
  const findFile = (tipe) => files.find((f) => f.tipe === tipe);
  const cv = findFile("cv");
  const transkrip = findFile("transkrip");
  const surat = findFile("surat");
  return {
    id: p.id,
    nama: p.nama,
    nim: p.nim,
    email: p.email,
    divisi: p.divisi_pilihan,
    assigned_divisi: p.divisi_assigned || null,
    assigned_by: p.assigned_by || null,
    assigned_at: p.assigned_at || null,
    urutan: p.urutan,
    status: p.status,
    created_at: p.created_at,
    verified_at: p.verified_at || null,
    tanggal_masuk: p.tanggal_masuk || null,
    acceptance_sent_at: p.acceptance_sent_at || null,
    has_password: Boolean(p.password_hash),
    // Hanya dikirim ke admin saat email belum dikonfigurasi (mode uji lokal).
    ...(includeDevCode && p.verified_at === null
      ? { dev_verification_code: p.verification_code || null }
      : {}),
    cv_url: cv ? getPublicUrl(cv.storage_path) : null,
    transkrip_url: transkrip ? getPublicUrl(transkrip.storage_path) : null,
    surat_persetujuan_url: surat ? getPublicUrl(surat.storage_path) : null,
  };
};

/*
 * ENDPOINT: POST /api/pendaftaran
 * Public: form submit pendaftaran
 */
router.post(
  "/pendaftaran",
  upload.fields([
    { name: "cv", maxCount: 1 },
    { name: "transkrip", maxCount: 1 },
    { name: "surat_persetujuan", maxCount: 1 },
  ]),
  async (req, res) => {
    const conn = await pool.getConnection();
    try {
      const { nama, nim, divisi, email, password } = req.body;
      const files = req.files || {};

      if (!nama || !nim || !divisi || !email) {
        return res.status(400).json({
          success: false,
          message: "Nama, NIM, divisi, dan email wajib diisi",
        });
      }
      if (!password || password.length < 8) {
        return res.status(400).json({
          success: false,
          message: "Password minimal 8 karakter",
        });
      }
      if (!NAMA_DIZINKAN.test(nama)) {
        return res.status(400).json({
          success: false,
          message: "Nama hanya boleh huruf, angka, spasi, titik, koma, dan tanda hubung",
        });
      }
      if (!NIM_DIZINKAN.test(nim)) {
        return res.status(400).json({
          success: false,
          message: "NIM/NISN hanya boleh huruf, angka, titik, dan tanda hubung",
        });
      }
      if (!DIVISI_OPTIONS.includes(divisi)) {
        return res.status(400).json({
          success: false,
          message: `Divisi tidak valid. Pilihan: ${DIVISI_OPTIONS.join(", ")}`,
        });
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res
          .status(400)
          .json({ success: false, message: "Format email tidak valid" });
      }
      if (!files.cv || !files.transkrip || !files.surat_persetujuan) {
        return res.status(400).json({
          success: false,
          message: "File CV, transkrip, dan surat persetujuan wajib diupload",
        });
      }

      // Cek duplikat NIM/email
      const [dupRows] = await conn.query(
        "SELECT id, nim, email FROM pendaftar WHERE nim = ? OR email = ? LIMIT 1",
        [nim, email],
      );
      if (dupRows.length > 0) {
        return res.status(409).json({
          success: false,
          message: "NIM atau email sudah pernah digunakan untuk pendaftaran",
        });
      }

      // Hitung urutan (auto increment sederhana: COUNT + 1)
      const [countRows] = await conn.query(
        "SELECT COUNT(*) AS total FROM pendaftar",
      );
      const urutan = (countRows[0]?.total || 0) + 1;
      const status = urutan <= 30 ? "priority" : "pending";

      const passwordHash = await bcrypt.hash(password, 10);

      // Kalau user sudah klik "Kirim Code" sebelum daftar, pakai kode itu
      // supaya tidak perlu verifikasi dua kali.
      const kunci = kunciEmail(email);
      const pernahDihapus = emailDihapus.has(kunci);
      const sementara = pernahDihapus ? null : kodeSementara.get(kunci);
      const sementaraMasihBerlaku =
        sementara && sementara.expiresAt > Date.now();
      const sudahVerifikasiAwal = Boolean(
        sementaraMasihBerlaku && sementara.verified,
      );
      const kodeVerifikasi = sementaraMasihBerlaku
        ? sementara.code
        : buatKodeVerifikasi();
      const expiresAt = sementaraMasihBerlaku
        ? new Date(sementara.expiresAt).toISOString().slice(0, 19).replace("T", " ")
        : expired15Menit();

      const [insertRes] = await conn.query(
        `INSERT INTO pendaftar
          (nama, nim, email, divisi_pilihan, urutan, status,
           password_hash, verification_code, verification_expires_at, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nama,
          nim,
          email,
          divisi,
          urutan,
          status,
          passwordHash,
          kodeVerifikasi,
          expiresAt,
          sudahVerifikasiAwal ? new Date().toISOString().slice(0, 19).replace("T", " ") : null,
        ],
      );
      const pendaftarId = insertRes.insertId;
      kodeSementara.delete(kunci);
      emailDihapus.delete(kunci);

      // Upload 3 file ke disk
      const safeName = (s) => s.replace(/[^a-zA-Z0-9._-]/g, "_");
      const tasks = [
        { tipe: "cv", field: "cv" },
        { tipe: "transkrip", field: "transkrip" },
        { tipe: "surat", field: "surat_persetujuan" },
      ];
      const fileRows = [];

      for (const task of tasks) {
        const fileObj = files[task.field][0];
        const timestamp = Date.now();
        const random = Math.random().toString(36).substring(2, 8);
        const storagePath = `pendaftaran/${pendaftarId}/${task.tipe}_${timestamp}_${random}_${safeName(fileObj.originalname)}`;

        const result = await uploadFile(storagePath, fileObj.buffer, fileObj.mimetype);
        if (!result.ok) {
          console.error(`Upload ${task.tipe} gagal:`, result.error);
        }
        fileRows.push({
          pendaftar_id: pendaftarId,
          tipe: task.tipe,
          filename: storagePath,
          original_name: fileObj.originalname,
          file_size: fileObj.size,
          mime_type: fileObj.mimetype,
          storage_path: storagePath,
        });
      }

      await conn.query(
        `INSERT INTO pendaftar_files
          (pendaftar_id, tipe, filename, original_name, file_size, mime_type, storage_path)
         VALUES ?`,
        [
          fileRows.map((r) => [
            r.pendaftar_id,
            r.tipe,
            r.filename,
            r.original_name,
            r.file_size,
            r.mime_type,
            r.storage_path,
          ]),
        ],
      );

      // Ambil data pendaftar final
      const [finalRows] = await conn.query(
        "SELECT * FROM pendaftar WHERE id = ?",
        [pendaftarId],
      );

      // Kalau email sudah diverifikasi sebelumnya, tidak perlu kirim kode lagi.
      const kirim = sudahVerifikasiAwal
        ? { ok: true, skipped: false }
        : await kirimKodeVerifikasi(email, kodeVerifikasi);

      return res.status(201).json({
        success: true,
        message: sudahVerifikasiAwal
          ? "Pendaftaran berhasil. Email kamu sudah terverifikasi."
          : kirim.ok
            ? "Pendaftaran berhasil. Cek email untuk kode verifikasi 6 digit."
            : "Pendaftaran berhasil, tetapi email verifikasi belum dapat dikirim. Hubungi admin.",
        email_sent: Boolean(kirim.ok),
        email_skipped: Boolean(kirim.skipped),
        already_verified: sudahVerifikasiAwal,
        data: buildPendaftarResponse(finalRows[0], fileRows),
      });
    } catch (err) {
      console.error("Pendaftaran error:", err);
      return res
        .status(500)
        .json({ success: false, message: err.message || "Terjadi kesalahan server" });
    } finally {
      conn.release();
    }
  },
);

/*
 * ENDPOINT: POST /api/pendaftaran/verify-email
 * Publik: cocokkan kode 6 digit yang dikirim ke email pendaftar.
 */
router.post("/pendaftaran/verify-email", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { email, code } = req.body;
    if (!email || !code) {
      return res.status(400).json({
        success: false,
        message: "Email dan kode verifikasi wajib diisi",
      });
    }
    if (!/^\d{6}$/.test(String(code))) {
      return res.status(400).json({
        success: false,
        message: "Kode verifikasi harus 6 angka",
      });
    }

    const [rows] = await conn.query(
      `SELECT id, verification_code, verification_expires_at,
              verification_attempts, verified_at
       FROM pendaftar WHERE email = ? LIMIT 1`,
      [email],
    );
    if (rows.length === 0) {
      // Email belum mendaftar: cek kode sementara hasil tombol "Kirim Code".
      const sementara = kodeSementara.get(kunciEmail(email));
      if (!sementara) {
        return res.status(404).json({
          success: false,
          message: "Kode tidak ditemukan. Klik Kirim Code terlebih dahulu.",
        });
      }
      if (sementara.verified) {
        return res.json({
          success: true,
          pre_registration: true,
          message: "Email sudah terverifikasi. Silakan lanjutkan pendaftaran.",
        });
      }
      if ((sementara.attempts || 0) >= 5) {
        return res.status(429).json({
          success: false,
          message: "Terlalu banyak percobaan. Klik Kirim Code lagi.",
        });
      }
      if (sementara.expiresAt < Date.now()) {
        return res.status(400).json({
          success: false,
          message: "Kode kedaluwarsa. Klik Kirim Code.",
        });
      }
      if (sementara.code !== String(code)) {
        sementara.attempts = (sementara.attempts || 0) + 1;
        return res.status(400).json({ success: false, message: "Kode verifikasi salah" });
      }
      sementara.verified = true;
      return res.json({
        success: true,
        pre_registration: true,
        message: "Email berhasil diverifikasi. Silakan lanjutkan pendaftaran.",
      });
    }
    const p = rows[0];
    if (p.verified_at) {
      return res.json({ success: true, message: "Email sudah terverifikasi" });
    }
    if ((p.verification_attempts || 0) >= 5) {
      return res.status(429).json({
        success: false,
        message: "Terlalu banyak percobaan. Hubungi admin untuk kirim ulang kode.",
      });
    }
    if (!p.verification_code || String(p.verification_code) !== String(code)) {
      await conn.query(
        "UPDATE pendaftar SET verification_attempts = verification_attempts + 1 WHERE id = ?",
        [p.id],
      );
      return res.status(400).json({
        success: false,
        message: "Kode verifikasi salah",
      });
    }
    const kedaluwarsa = parseWaktuUTC(p.verification_expires_at);
    if (kedaluwarsa && kedaluwarsa.getTime() < Date.now()) {
      return res.status(400).json({
        success: false,
        message: "Kode kedaluwarsa. Klik Kirim Code.",
      });
    }

    await conn.query(
      "UPDATE pendaftar SET verified_at = NOW(), verification_code = NULL WHERE id = ?",
      [p.id],
    );
    return res.json({ success: true, message: "Email berhasil diverifikasi" });
  } catch (err) {
    console.error("Verify email error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

/*
 * ENDPOINT: POST /api/pendaftaran/resend-code
 * Publik: kirim ulang kode verifikasi 6 digit.
 */
router.post("/pendaftaran/resend-code", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Email wajib diisi",
      });
    }
    const [rows] = await conn.query(
      "SELECT id, verified_at FROM pendaftar WHERE email = ? LIMIT 1",
      [email],
    );
    if (rows.length === 0) {
      // Belum terdaftar → kirim kode sementara supaya alur verifikasi bisa dicoba dulu.
      const kode = buatKodeVerifikasi();
      kodeSementara.set(kunciEmail(email), {
        code: kode,
        expiresAt: Date.now() + 15 * 60 * 1000,
        verified: false,
        attempts: 0,
      });
      const kirim = await kirimKodeVerifikasi(email, kode);
      return res.json({
        success: true,
        pre_registration: true,
        message: kirim.ok
          ? "Kode verifikasi dikirim ke email. Lanjutkan mengisi pendaftaran."
          : "Kode dibuat, tetapi email belum dapat dikirim. Hubungi admin.",
        email_sent: Boolean(kirim.ok),
      });
    }
    if (rows[0].verified_at) {
      return res.json({ success: true, message: "Email sudah terverifikasi" });
    }

    const kode = buatKodeVerifikasi();
    await conn.query(
      `UPDATE pendaftar
       SET verification_code = ?, verification_expires_at = ?, verification_attempts = 0
       WHERE id = ?`,
      [kode, expired15Menit(), rows[0].id],
    );

    const kirim = await kirimKodeVerifikasi(email, kode);

    return res.json({
      success: true,
      message: kirim.ok
        ? "Kode verifikasi dikirim ke email"
        : "Kode dibuat, tetapi email belum dapat dikirim. Hubungi admin.",
      email_sent: Boolean(kirim.ok),
    });
  } catch (err) {
    console.error("Resend code error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

/*
 * ENDPOINT: GET /api/pendaftaran
 * Admin: list semua pendaftar
 */
router.get("/pendaftaran", verifyAdminPendaftaran, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const [pendaftarRows] = await conn.query(
      "SELECT * FROM pendaftar ORDER BY urutan ASC",
    );
    if (pendaftarRows.length === 0) {
      return res.json({ success: true, data: [], total: 0 });
    }

    const ids = pendaftarRows.map((p) => p.id);
    // Buat placeholder ?,?,?...
    const placeholders = ids.map(() => "?").join(",");
    const [files] = await conn.query(
      `SELECT * FROM pendaftar_files WHERE pendaftar_id IN (${placeholders})`,
      ids,
    );

    const filesByPendaftar = (files || []).reduce((acc, f) => {
      if (!acc[f.pendaftar_id]) acc[f.pendaftar_id] = [];
      acc[f.pendaftar_id].push(f);
      return acc;
    }, {});

    const data = pendaftarRows.map((p) =>
      buildPendaftarResponse(
        p,
        filesByPendaftar[p.id] || [],
        !isMailConfigured(),
      ),
    );

    return res.json({ success: true, data, total: data.length });
  } catch (err) {
    console.error("Fetch pendaftar error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

/*
 * ENDPOINT: PUT /api/pendaftaran/:id
 * Admin: update assigned_divisi
 */
router.put("/pendaftaran/:id", verifyAdminPendaftaran, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const pendaftarId = parseInt(req.params.id, 10);
    if (isNaN(pendaftarId)) {
      return res
        .status(400)
        .json({ success: false, message: "ID tidak valid" });
    }
    const { assigned_divisi, admin_nama, tanggal_masuk } = req.body;
    if (!assigned_divisi) {
      return res
        .status(400)
        .json({ success: false, message: "assigned_divisi wajib diisi" });
    }
    if (!DIVISI_OPTIONS.includes(assigned_divisi)) {
      return res.status(400).json({
        success: false,
        message: `Divisi tidak valid. Pilihan: ${DIVISI_OPTIONS.join(", ")}`,
      });
    }

    const [existingRows] = await conn.query(
      "SELECT * FROM pendaftar WHERE id = ? LIMIT 1",
      [pendaftarId],
    );
    if (existingRows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Pendaftar tidak ditemukan" });
    }
    const existing = existingRows[0];

    const MAX_PER_DIVISI = 6;
    if (existing.divisi_assigned !== assigned_divisi) {
      const [countRows] = await conn.query(
        "SELECT COUNT(*) AS total FROM pendaftar WHERE divisi_assigned = ? AND id <> ?",
        [assigned_divisi, pendaftarId],
      );
      if ((countRows[0]?.total || 0) >= MAX_PER_DIVISI) {
        return res.status(400).json({
          success: false,
          message: `Divisi ${assigned_divisi} sudah penuh (maksimal ${MAX_PER_DIVISI} peserta)`,
        });
      }
    }

    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await conn.query(
      `UPDATE pendaftar
       SET divisi_assigned = ?, status = 'assigned', assigned_at = ?, assigned_by = ?,
           tanggal_masuk = COALESCE(?, tanggal_masuk)
       WHERE id = ?`,
      [
        assigned_divisi,
        now,
        admin_nama || req.admin.username,
        tanggal_masuk || null,
        pendaftarId,
      ],
    );

    const [updatedRows] = await conn.query(
      "SELECT * FROM pendaftar WHERE id = ?",
      [pendaftarId],
    );

    // Notifikasi otomatis saat pendaftar diterima (divisi ditetapkan).
    const surat = await kirimSuratPenerimaan(pendaftarId);
    return res.json({
      success: true,
      data: updatedRows[0],
      email_sent: surat.ok,
      message: surat.ok
        ? "Divisi diupdate & Acceptance Letter terkirim ke email pendaftar"
        : `Divisi diupdate. ${surat.message}`,
    });
  } catch (err) {
    console.error("Update error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

/*
 * ENDPOINT: POST /api/pendaftaran/:id/acceptance-letter
 * Admin: kirim Acceptance Letter hanya untuk pendaftar yang sudah dapat divisi.
 */
router.post(
  "/pendaftaran/:id/acceptance-letter",
  verifyAdminPendaftaran,
  async (req, res) => {
    try {
      const pendaftarId = parseInt(req.params.id, 10);
      if (isNaN(pendaftarId)) {
        return res.status(400).json({ success: false, message: "ID tidak valid" });
      }

      const hasil = await kirimSuratPenerimaan(pendaftarId);
      if (!hasil.ok) {
        const status = hasil.message.includes("tidak ditemukan")
          ? 404
          : hasil.message.includes("belum mendapat divisi")
            ? 400
            : 502;
        return res.status(status).json({ success: false, message: hasil.message });
      }
      return res.json({ success: true, message: hasil.message });
    } catch (err) {
      console.error("Acceptance letter error:", err);
      return res.status(500).json({ success: false, message: "Server error" });
    }
  },
);

/*
 * ENDPOINT: DELETE /api/pendaftaran/:id
 * Admin: hapus pendaftar + file
 */
router.delete("/pendaftaran/:id", verifyAdminPendaftaran, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const pendaftarId = parseInt(req.params.id, 10);
    if (isNaN(pendaftarId)) {
      return res
        .status(400)
        .json({ success: false, message: "ID tidak valid" });
    }

    const [files] = await conn.query(
      "SELECT storage_path FROM pendaftar_files WHERE pendaftar_id = ?",
      [pendaftarId],
    );

    // Ambil email sebelum baris dihapus, supaya status verifikasinya ikut direset.
    const [pendaftarRows] = await conn.query(
      "SELECT email FROM pendaftar WHERE id = ? LIMIT 1",
      [pendaftarId],
    );
    const email = pendaftarRows[0]?.email;

    // Hapus file di disk (best effort)
    for (const f of files) {
      if (f.storage_path) {
        await deleteFile(f.storage_path);
      }
    }

    // Hapus pendaftar (ON DELETE CASCADE hapus pendaftar_files)
    await conn.query("DELETE FROM pendaftar WHERE id = ?", [pendaftarId]);

    // Reset verifikasi email: kode sementara di memory dibuang dan ditandai
    // sebagai "pernah dihapus" supaya email bisa mendaftar & verifikasi ulang.
    if (email) {
      kodeSementara.delete(kunciEmail(email));
      emailDihapus.add(kunciEmail(email));
      console.log(`🔄 Verifikasi email direset: ${email}`);
    }

    return res.json({
      success: true,
      message: "Pendaftar beserta status verifikasi email-nya berhasil dihapus",
    });
  } catch (err) {
    console.error("Delete error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  } finally {
    conn.release();
  }
});

/*
 * ENDPOINT: GET /api/pendaftaran/file/:id/:type
 * Stream file PDF (untuk inline preview)
 * type: 'cv' | 'transkrip' | 'surat_persetujuan'
 */
router.get("/pendaftaran/file/:id/:type", async (req, res) => {
  try {
    const pendaftarId = parseInt(req.params.id, 10);
    const { type } = req.params;

    const tipeMap = {
      cv: "cv",
      transkrip: "transkrip",
      surat_persetujuan: "surat",
    };
    const dbTipe = tipeMap[type];
    if (!dbTipe) {
      return res
        .status(400)
        .json({ success: false, message: "Tipe file tidak valid" });
    }

    const conn = await pool.getConnection();
    let file;
    try {
      const [rows] = await conn.query(
        "SELECT * FROM pendaftar_files WHERE pendaftar_id = ? AND tipe = ? LIMIT 1",
        [pendaftarId, dbTipe],
      );
      file = rows[0];
    } finally {
      conn.release();
    }

    if (!file) {
      return res
        .status(404)
        .json({ success: false, message: "File metadata tidak ditemukan di database" });
    }
    if (!file.storage_path) {
      return res.status(404).json({
        success: false,
        message: "File belum ada di storage (data lama)",
      });
    }

    const absPath = getAbsolutePath(file.storage_path);
    if (!fs.existsSync(absPath)) {
      return res
        .status(404)
        .json({ success: false, message: "File tidak ada di disk" });
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${file.original_name}"`);
    res.setHeader("Cache-Control", "public, max-age=300");
    fs.createReadStream(absPath).pipe(res);
  } catch (err) {
    console.error("Serve file error:", err);
    return res
      .status(500)
      .json({ success: false, message: "Server error: " + err.message });
  }
});

/*
 * ENDPOINT: GET /api/pendaftaran/file-url/:id/:type
 * Return direct public URL
 */
router.get("/pendaftaran/file-url/:id/:type", async (req, res) => {
  try {
    const pendaftarId = parseInt(req.params.id, 10);
    const { type } = req.params;

    const tipeMap = { cv: "cv", transkrip: "transkrip", surat_persetujuan: "surat" };
    const dbTipe = tipeMap[type];
    if (!dbTipe) {
      return res
        .status(400)
        .json({ success: false, message: "Tipe file tidak valid" });
    }

    const conn = await pool.getConnection();
    let file;
    try {
      const [rows] = await conn.query(
        "SELECT * FROM pendaftar_files WHERE pendaftar_id = ? AND tipe = ? LIMIT 1",
        [pendaftarId, dbTipe],
      );
      file = rows[0];
    } finally {
      conn.release();
    }

    if (!file) {
      return res
        .status(404)
        .json({ success: false, message: "File tidak ditemukan" });
    }

    const publicUrl = file.storage_path ? getPublicUrl(file.storage_path) : null;
    return res.json({
      success: true,
      data: {
        id: file.id,
        tipe: file.tipe,
        original_name: file.original_name,
        storage_path: file.storage_path,
        public_url: publicUrl,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

export default router;
