const bcrypt = require("bcryptjs");
const { getPrisma } = require("../_lib/prisma");

module.exports = async function handler(req, res) {
  // CORS headers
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

    const { token } = req.query;
    const { password } = req.body;

    // 1. Pastikan password diisi
    if (!password) {
      return res.status(400).json({ success: false, message: "Password wajib diisi" });
    }

    // 2. Cari user berdasarkan token
    const user = await prisma.user.findFirst({ where: { resetToken: token } });

    if (!user) {
      return res.status(404).json({ success: false, message: "Token tidak valid" });
    }

    // 3. Pastikan token belum kadaluarsa
    const expiration = user.resetTokenExpiration
      ? new Date(user.resetTokenExpiration)
      : null;

    if (!expiration || expiration < Date.now()) {
      return res.status(400).json({ success: false, message: "Token kadaluarsa" });
    }

    // 4. Hash password baru
    const hashedPassword = await bcrypt.hash(password, 10);

    // 5. Update password dan hapus token
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiration: null,
      },
    });

    // 6. Response sukses
    return res.status(200).json({ success: true, message: "Password berhasil diubah" });
  } catch (error) {
    console.error("RESET PASSWORD ERROR:", error);
    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat mereset password",
    });
  }
};
