const bcrypt = require("bcryptjs");
const { getPrisma } = require("./_lib/prisma");
const { sendEmail } = require("./_lib/email");

module.exports = async function handler(req, res) {
  // CORS headers (harus sebelum cek method, agar OPTIONS preflight bisa dibalas)
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // Hanya izinkan POST
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  try {
    const prisma = getPrisma();

    console.log("REGISTER BODY:", req.body);

    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Semua field wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const existingUser = await prisma.user.findUnique({
      where: {
        email: normalizedEmail,
      },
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
        name: name.trim(),
        email: normalizedEmail,
        password: hashedPassword,
      },
    });

    /*
      Kirim email notifikasi pendaftaran
      Kalau gagal, user tetap dianggap berhasil daftar
    */
    try {
      await sendEmail(
        newUser.email,
        "Pendaftaran Berhasil - AiDunode",
        `
          <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #132238;">
            <h2>Halo, ${newUser.name}!</h2>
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

    return res.status(201).json({
      success: true,
      message: "Pendaftaran berhasil",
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
