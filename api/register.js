const bcrypt = require("bcryptjs");
const { getPrisma } = require("./_lib/prisma");
const { sendEmail } = require("./_lib/email");
const { signUserToken, escapeHtml, EMAIL_REGEX } = require("./_lib/auth");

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
    const { name, email, password } = req.body || {};

    if (
      typeof name !== "string" ||
      typeof email !== "string" ||
      typeof password !== "string" ||
      !name.trim() ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: "Semua field wajib diisi",
      });
    }

    const trimmedName = name.trim();
    const normalizedEmail = email.toLowerCase().trim();

    if (trimmedName.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Nama minimal 2 karakter",
      });
    }

    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: "Format email tidak valid",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password minimal 6 karakter",
      });
    }

    const existingUser = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "Email sudah terdaftar",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = await prisma.user.create({
      data: {
        name: trimmedName,
        email: normalizedEmail,
        password: hashedPassword,
      },
    });

    try {
      const safeName = escapeHtml(newUser.name);
      await sendEmail(
        newUser.email,
        "Pendaftaran Berhasil - AiDunode",
        `
          <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #132238;">
            <h2>Halo, ${safeName}!</h2>
            <p>Pendaftaran akun kamu di <strong>AiDunode</strong> berhasil.</p>
            <p>Sekarang kamu sudah bisa login dan mulai belajar.</p>
            <p style="margin-top: 24px;">Salam,<br><strong>Tim AiDunode</strong></p>
          </div>
        `
      );
      console.log("EMAIL REGISTER SUCCESS:", newUser.email);
    } catch (emailError) {
      console.error("EMAIL REGISTER ERROR:", emailError.message);
    }

    const token = signUserToken(newUser);

    return res.status(201).json({
      success: true,
      message: "Pendaftaran berhasil",
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
      },
    });
  } catch (error) {
    console.error("REGISTER ERROR FULL:", error);
    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat pendaftaran",
    });
  }
};
