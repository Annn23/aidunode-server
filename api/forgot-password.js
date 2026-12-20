const crypto = require("crypto");
const { getPrisma } = require("./_lib/prisma");
const { sendEmail } = require("./_lib/email");
const { escapeHtml, getFrontendUrl } = require("./_lib/auth");
const { hashResetToken } = require("./_lib/security");

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  try {
    const prisma = getPrisma();
    const { email } = req.body || {};

    if (typeof email !== "string" || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: "Email wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Email tidak terdaftar",
      });
    }

    const rawResetToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = hashResetToken(rawResetToken);
    const resetTokenExpiration = new Date(Date.now() + 3600000); // 1 jam

    await prisma.user.update({
      where: { email: normalizedEmail },
      data: {
        resetToken: hashedToken,
        resetTokenExpiration,
      },
    });

    const frontendUrl = getFrontendUrl(req);
    const resetUrl = `${frontendUrl}/reset-password/${rawResetToken}`;
    const safeName = escapeHtml(user.name);

    await sendEmail(
      user.email,
      "Reset Password - AiDunode",
      `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #132238;">
          <h2>Halo, ${safeName}!</h2>
          <p>Untuk mereset password akun kamu, klik link berikut:</p>
          <p><a href="${resetUrl}">${resetUrl}</a></p>
          <p>Link ini akan kadaluarsa dalam 1 jam.</p>
          <p style="margin-top: 24px;">Salam,<br><strong>Tim AiDunode</strong></p>
        </div>
      `
    );

    return res.status(200).json({
      success: true,
      message: "Link reset password telah dikirim ke email kamu",
    });
  } catch (error) {
    console.error("FORGOT PASSWORD ERROR:", error);
    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat mengirim link reset password",
    });
  }
};
