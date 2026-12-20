const bcrypt = require("bcryptjs");
const { getPrisma } = require("../_lib/prisma");
const { hashResetToken } = require("../_lib/security");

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

    const { token } = req.query || {};
    const { password } = req.body || {};

    if (!token || typeof token !== "string" || !/^[a-f0-9]{20,128}$/i.test(token)) {
      return res.status(400).json({ success: false, message: "Token tidak valid" });
    }

    if (typeof password !== "string" || !password) {
      return res.status(400).json({ success: false, message: "Password wajib diisi" });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, message: "Password minimal 6 karakter" });
    }

    const hashedIncoming = hashResetToken(token);
    let user = await prisma.user.findFirst({ where: { resetToken: hashedIncoming } });
    if (!user) {
      user = await prisma.user.findFirst({ where: { resetToken: token } });
    }

    if (!user) {
      return res.status(404).json({ success: false, message: "Token tidak valid" });
    }

    const expiration = user.resetTokenExpiration
      ? new Date(user.resetTokenExpiration)
      : null;

    if (!expiration || expiration.getTime() < Date.now()) {
      return res.status(400).json({ success: false, message: "Token kadaluarsa" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiration: null,
      },
    });

    return res.status(200).json({ success: true, message: "Password berhasil diubah" });
  } catch (error) {
    console.error("RESET PASSWORD ERROR:", error);
    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat mereset password",
    });
  }
};
