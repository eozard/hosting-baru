/*
 * Pengirim email melalui Resend HTTP API (tanpa dependency tambahan).
 *
 * Environment yang dipakai:
 *   RESEND_API_KEY  - API key Resend (wajib agar email benar-benar terkirim)
 *   MAIL_FROM       - pengirim, default: "PKL BPTI <onboarding@resend.dev>"
 *
 * Jika RESEND_API_KEY belum diisi, fungsi hanya mencatat log dan mengembalikan
 * skipped: true supaya alur pendaftaran tetap berjalan.
 */

const RESEND_URL = "https://api.resend.com/emails";

export const isMailConfigured = () => Boolean(process.env.RESEND_API_KEY);

export const sendMail = async ({ to, subject, html, text }) => {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      `⚠️  RESEND_API_KEY belum diisi — email dilewati: "${subject}" → ${to}`,
    );
    return { ok: false, skipped: true, message: "Email belum dikonfigurasi" };
  }

  try {
    const response = await fetch(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.MAIL_FROM || "PKL BPTI <onboarding@resend.dev>",
        to: [to],
        subject,
        html,
        text,
      }),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("❌ Resend error:", response.status, body);
      return {
        ok: false,
        message: body.message || `Gagal mengirim email (${response.status})`,
      };
    }
    console.log(`✅ Email terkirim ke ${to} (id: ${body.id})`);
    return { ok: true, id: body.id };
  } catch (error) {
    console.error("❌ Email error:", error.message);
    return { ok: false, message: error.message };
  }
};
