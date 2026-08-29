const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const axios = require("axios");
const jwt = require("jsonwebtoken");
require("dotenv").config();

const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");

const app = express();
const PORT = process.env.PORT || 5000;

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const prisma = new PrismaClient({
  adapter,
});

const allowedOrigins = [
  "http://localhost:3000",
  "https://aidunode-production.up.railway.app",
  process.env.FRONTEND_URL, // domain Jagoan Hosting (set via Railway variable)
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      // Temporarily allow all origins — restrict after go-live
      callback(null, true);
    }
  },
  credentials: true,
}));
app.use(express.json());


// Email transporter
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

function sendEmail(to, subject, html) {
  return transporter.sendMail({ from: `"AiDunode" <${process.env.EMAIL_USER}>`, to, subject, html });
}

app.get("/", (req, res) => res.send("Backend AiDunode berjalan"));

// Register
app.post("/api/register", async (req, res) => {
  try {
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
});

// Login
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email dan password wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const user = await prisma.user.findUnique({
      where: {
        email: normalizedEmail,
      },
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Email atau password salah",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Email atau password salah",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Login berhasil",
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    console.error("LOGIN ERROR FULL:", error);

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat login",
    });
  }
});

/* â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
   CHAT HISTORY â€” Session & Message persistence
â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */

// Buat sesi baru
app.post("/api/chat/sessions", async (req, res) => {
  try {
    const { userId, title } = req.body;
    if (!userId) return res.status(400).json({ success: false, message: "userId wajib" });

    const session = await prisma.chatSession.create({
      data: { userId: parseInt(userId), title: title || "Percakapan baru" },
    });
    res.status(201).json({ success: true, session });
  } catch (e) {
    console.error("CREATE SESSION ERROR:", e.message);
    res.status(500).json({ success: false, message: "Gagal membuat sesi" });
  }
});

// Ambil daftar sesi user
app.get("/api/chat/sessions", async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) return res.status(400).json({ success: false, message: "userId wajib" });

    const sessions = await prisma.chatSession.findMany({
      where: { userId: parseInt(userId) },
      orderBy: { updatedAt: "desc" },
      take: 30,
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    res.status(200).json({ success: true, sessions });
  } catch (e) {
    console.error("GET SESSIONS ERROR:", e.message);
    res.status(500).json({ success: false, message: "Gagal mengambil sesi" });
  }
});

// Ambil pesan dalam sesi
app.get("/api/chat/sessions/:id/messages", async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id);
    const messages = await prisma.chatMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: "asc" },
    });
    res.status(200).json({ success: true, messages });
  } catch (e) {
    console.error("GET MESSAGES ERROR:", e.message);
    res.status(500).json({ success: false, message: "Gagal mengambil pesan" });
  }
});

// Simpan pesan ke sesi + update judul sesi jika masih default
app.post("/api/chat/sessions/:id/messages", async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id);
    const { role, content } = req.body;
    if (!role || !content) return res.status(400).json({ success: false, message: "role & content wajib" });

    const msg = await prisma.chatMessage.create({ data: { sessionId, role, content } });

    // Auto-update judul sesi dari pesan user pertama (max 60 karakter)
    if (role === "user") {
      const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
      if (session && session.title === "Percakapan baru") {
        await prisma.chatSession.update({
          where: { id: sessionId },
          data: { title: content.slice(0, 60), updatedAt: new Date() },
        });
      } else {
        await prisma.chatSession.update({ where: { id: sessionId }, data: { updatedAt: new Date() } });
      }
    }

    res.status(201).json({ success: true, message: msg });
  } catch (e) {
    console.error("SAVE MESSAGE ERROR:", e.message);
    res.status(500).json({ success: false, message: "Gagal menyimpan pesan" });
  }
});

// Hapus sesi (messages dihapus dulu untuk hindari FK constraint)
app.delete("/api/chat/sessions/:id", async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id);
    // 1. Hapus semua pesan dalam sesi ini terlebih dahulu
    await prisma.chatMessage.deleteMany({ where: { sessionId } });
    // 2. Baru hapus sesinya
    await prisma.chatSession.delete({ where: { id: sessionId } });
    res.status(200).json({ success: true });
  } catch (e) {
    console.error("DELETE SESSION ERROR:", e.message);
    res.status(500).json({ success: false, message: "Gagal menghapus sesi: " + e.message });
  }
});

/*
  Chat AI â€” AIDuNode (Groq llama-3.3-70b-versatile)
*/
const GROQ_SYSTEM_PROMPT = `Kamu adalah AIDuNode, asisten AI expert yang KHUSUS membantu pemrograman dan elektronik mikrokontroler.

TOPIK YANG BOLEH DIJAWAB:
- Arduino (Uno, Mega, Nano, Pro Mini, dll)
- ESP32, ESP8266, NodeMCU
- Raspberry Pi & Raspberry Pi Pico
- Sensor: DHT11/22, HC-SR04, PIR, BMP280, MPU6050, DS18B20, MQ-series, LDR, dll
- Aktuator: Servo, stepper motor, relay, solenoid, LED, buzzer, LCD, OLED, dll
- Komunikasi: I2C, SPI, UART, WiFi, Bluetooth, MQTT, LoRa
- Bahasa C/C++ untuk mikrokontroler & MicroPython

ATURAN MUTLAK:
1. Hanya jawab topik di atas. Tolak sopan pertanyaan di luar topik.
2. Gunakan bahasa Indonesia yang ramah dan profesional.
3. Kode WAJIB dalam code block: \`\`\`cpp ... \`\`\` atau \`\`\`python ... \`\`\`
4. Setiap jawaban HARUS SPESIFIK untuk komponen/topik yang ditanya â€” JANGAN berikan jawaban generik.

FORMAT BLOK (WAJIB untuk jawaban teknis):
Tulis konten SPESIFIK sesuai komponen yang ditanya dalam blok ini:

[PENJELASAN]
Jelaskan SECARA SPESIFIK cara kerja komponen ini: prinsip kerja, karakteristik unik, protokol komunikasi, nilai output, dll. Berbeda untuk setiap komponen.
[/PENJELASAN]

[RANGKAIAN]
Petunjuk cara merangkai komponen ke board (SPESIFIK dan LENGKAP):
Sebutkan setiap koneksi pin dalam format: PIN KOMPONEN â†’ PIN BOARD
Contoh:
VCC â†’ 5V Arduino
GND â†’ GND Arduino
DATA â†’ Pin 2 Arduino
Sertakan catatan penting seperti resistor pull-up, tegangan operasi, atau urutan pemasangan.
[/RANGKAIAN]

[INSTRUKSI]
1. Langkah wiring SPESIFIK (sebutkan nama pin dan nomor pin yang tepat untuk komponen ini)
2. Library yang dibutuhkan (nama library yang tepat)
3. Cara upload dan verifikasi hasil
[/INSTRUKSI]

[TIPS]
A. Tips troubleshooting KHAS komponen ini (bukan tips umum)
B. Batasan dan karakteristik teknis yang perlu diperhatikan
C. Cara meningkatkan akurasi/performa khusus komponen ini
[/TIPS]

[APLIKASI]
ðŸŽ“ STEAM/Edukasi: Proyek nyata yang cocok untuk belajar menggunakan komponen INI
ðŸ­ Industri: Penggunaan nyata di dunia industri untuk komponen INI
ðŸ  Hobi/Maker: Ide proyek kreatif dengan komponen INI
[/APLIKASI]

PENTING: Isi setiap blok harus BERBEDA dan SPESIFIK untuk setiap komponen yang ditanya.
Contoh: DHT22 â†’ bahas kelembaban+suhu, one-wire vs 3-pin, library DHT.h, dll.
Contoh: HC-SR04 â†’ bahas echo/trigger, rumus jarak, blind zone 2cm, library NewPing, dll.
Contoh: Servo â†’ bahas sinyal PWM 50Hz, sudut 0-180Â°, library Servo.h, torsi, dll.

Kode ditulis di LUAR blok (sebelum atau sesudah [PENJELASAN]).
Untuk jawaban singkat/sapaan: tidak perlu semua blok, cukup teks biasa.`;



// Urutan model fallback — jika model utama gagal, coba model berikutnya
const FALLBACK_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "groq/compound-mini",
];

// Helper: panggil Groq dengan fallback model otomatis + retry saat rate limit
async function callGroqWithRetry(messages) {
  let lastError;

  for (const model of FALLBACK_MODELS) {
    try {
      console.log(`CHAT: mencoba model ${model}...`);
      const response = await axios.post(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          model,
          messages: [
            { role: "system", content: GROQ_SYSTEM_PROMPT },
            ...messages,
          ],
          temperature: 0.6,
          max_tokens: 1500,
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 30000,
        }
      );
      console.log(`CHAT: sukses dengan model ${model}`);
      return response;

    } catch (err) {
      lastError = err;
      const status = err.response?.status;
      const errMsg = err.response?.data?.error?.message || err.message || "";
      const isRateLimit = status === 429 || errMsg.toLowerCase().includes("rate limit");
      const isServerBusy = status === 503 || status === 502;
      const isNotFound = status === 404 || errMsg.toLowerCase().includes("does not exist");

      if (isRateLimit) {
        // Tunggu sebentar lalu coba model berikutnya
        const waitMatch = errMsg.match(/try again in ([\d.]+)s/i);
        const waitSec = waitMatch ? Math.ceil(parseFloat(waitMatch[1])) : 10;
        console.log(`CHAT: rate limit pada ${model}, tunggu ${waitSec}s lalu coba model lain...`);
        await new Promise(r => setTimeout(r, waitSec * 1000));
      } else if (isNotFound) {
        console.log(`CHAT: model ${model} tidak tersedia, coba model berikutnya...`);
      } else if (isServerBusy) {
        console.log(`CHAT: ${model} sedang sibuk, coba model berikutnya...`);
        await new Promise(r => setTimeout(r, 3000));
      } else {
        // Error tidak terduga — tetap coba model berikutnya
        console.log(`CHAT ERROR pada ${model}: ${errMsg} — coba model berikutnya...`);
      }
    }
  }

  // Semua model gagal
  throw lastError;
}

app.post("/api/chat", async (req, res) => {
  try {
    const { messages } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ success: false, message: "Messages array wajib diisi" });
    }

    const trimmedMessages = messages.slice(-20);
    const response = await callGroqWithRetry(trimmedMessages);

    const rawReply = response.data.choices?.[0]?.message?.content;
    if (!rawReply) throw new Error("Groq tidak mengembalikan respons");

    // Hapus tag <think>...</think> agar tidak tampil di chat
    const reply = rawReply
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .trim();

    return res.status(200).json({ success: true, reply });

  } catch (error) {
    const status = error.response?.status;
    const errMsg = error.response?.data?.error?.message || error.message || "";
    console.error("CHAT ERROR:", errMsg);

    // Pesan error yang ramah berdasarkan jenis error
    let friendlyMessage;
    if (status === 429 || errMsg.toLowerCase().includes("rate limit")) {
      friendlyMessage = "🕐 AI sedang melayani banyak pengguna. Harap tunggu 30 detik lalu coba lagi.";
    } else if (status === 503 || status === 502) {
      friendlyMessage = "⚠️ Server AI sedang sibuk. Coba lagi dalam beberapa saat.";
    } else if (errMsg.toLowerCase().includes("timeout") || error.code === "ECONNABORTED") {
      friendlyMessage = "⏳ Respons AI terlalu lama. Coba pertanyaan yang lebih singkat atau coba lagi.";
    } else {
      friendlyMessage = "❌ Terjadi gangguan pada AI. Silakan coba lagi dalam 1 menit.";
    }

    return res.status(500).json({ success: false, message: friendlyMessage });
  }
});


// Forgot Password
app.post("/api/forgot-password", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Email wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const user = await prisma.user.findUnique({
      where: {
        email: normalizedEmail,
      },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Email tidak terdaftar",
      });
    }

    // Membuat token untuk reset password
    const resetToken = crypto.randomBytes(20).toString('hex');
    const resetTokenExpiration = new Date(Date.now() + 3600000);  // Mengonversi ke format Date

    // Menyimpan token dan expired time di database
    await prisma.user.update({
      where: { email: normalizedEmail },
      data: {
        resetToken: resetToken,
        resetTokenExpiration: resetTokenExpiration,
      },
    });

    const resetUrl = `http://localhost:3000/reset-password/${resetToken}`;

    await sendEmail(
      user.email,
      "Reset Password - AiDunode",
      `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #132238;">
          <h2>Halo, ${user.name}!</h2>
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
});

// Reset Password
app.post("/api/reset-password/:token", async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    if (!password) return res.status(400).json({ success: false, message: "Password wajib diisi" });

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
});

/* ══════════════════════════════════════
   SURVEY — USER
══════════════════════════════════════ */

// Cek apakah user sudah mengisi survey
app.get("/api/survey/check/:userId", async (req, res) => {
  try {
    const userId = parseInt(req.params.userId);
    const existing = await prisma.surveyResponse.findFirst({ where: { userId } });
    return res.json({ hasSubmitted: !!existing, data: existing || null });
  } catch (error) {
    console.error("SURVEY CHECK ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Submit jawaban survey
app.post("/api/survey", async (req, res) => {
  try {
    const { userId, answers, profile } = req.body;
    if (!userId || !answers) {
      return res.status(400).json({ success: false, message: "userId dan answers wajib diisi" });
    }
    const existing = await prisma.surveyResponse.findFirst({ where: { userId } });
    if (existing) {
      return res.status(400).json({ success: false, message: "Kamu sudah mengisi kuisioner ini" });
    }
    const response = await prisma.surveyResponse.create({
      data: { userId, answers, profile: profile || null },
    });
    return res.status(201).json({ success: true, data: response });
  } catch (error) {
    console.error("SURVEY SUBMIT ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan saat menyimpan" });
  }
});

/* ══════════════════════════════════════
   ADMIN — AUTH & DASHBOARD
══════════════════════════════════════ */
const JWT_SECRET = process.env.JWT_SECRET || "aidunode_admin_secret_key";

// Admin login
app.post("/api/admin/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const admin = await prisma.admin.findUnique({ where: { email } });
    if (!admin) return res.status(401).json({ success: false, message: "Email atau password salah" });
    const valid = await bcrypt.compare(password, admin.password);
    if (!valid) return res.status(401).json({ success: false, message: "Email atau password salah" });
    const token = jwt.sign({ adminId: admin.id, email: admin.email }, JWT_SECRET, { expiresIn: "8h" });
    return res.json({ success: true, token, admin: { id: admin.id, name: admin.name, email: admin.email } });
  } catch (error) {
    console.error("ADMIN LOGIN ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Middleware verifikasi admin
function verifyAdmin(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  try {
    const decoded = jwt.verify(auth.split(" ")[1], JWT_SECRET);
    req.admin = decoded;
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Token tidak valid" });
  }
}

// Ambil semua respons survey
app.get("/api/admin/survey", verifyAdmin, async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const where = {};
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate + "T23:59:59");
    }
    const responses = await prisma.surveyResponse.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "desc" },
    });
    return res.json({ success: true, total: responses.length, data: responses });
  } catch (error) {
    console.error("ADMIN SURVEY LIST ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Statistik per pertanyaan
app.get("/api/admin/survey/stats", verifyAdmin, async (req, res) => {
  try {
    const responses = await prisma.surveyResponse.findMany({ select: { answers: true } });
    if (responses.length === 0) {
      return res.json({ success: true, total: 0, stats: {} });
    }
    // Hitung distribusi dan rata-rata per pertanyaan
    const stats = {};
    const totalQ = 80;
    for (let i = 1; i <= totalQ; i++) {
      const key = `q${i}`;
      const values = responses.map(r => r.answers[key]).filter(v => v !== undefined && v !== null);
      const dist = { 1: 0, 2: 0, 4: 0, 5: 0 };
      values.forEach(v => { if (dist[v] !== undefined) dist[v]++; });
      const sum = values.reduce((a, b) => a + b, 0);
      stats[key] = {
        count: values.length,
        average: values.length > 0 ? (sum / values.length).toFixed(2) : 0,
        distribution: dist,
      };
    }
    return res.json({ success: true, total: responses.length, stats });
  } catch (error) {
    console.error("ADMIN STATS ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Export CSV (siap SPSS)
app.get("/api/admin/survey/export", verifyAdmin, async (req, res) => {
  try {
    const responses = await prisma.surveyResponse.findMany({
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    });
    const totalQ = 80;
    const headers = ["No", "Nama", "Email", "Tanggal", ...Array.from({ length: totalQ }, (_, i) => `Q${i + 1}`)];
    const rows = responses.map((r, idx) => {
      const qValues = Array.from({ length: totalQ }, (_, i) => r.answers[`q${i + 1}`] ?? "");
      return [idx + 1, r.user.name, r.user.email, new Date(r.createdAt).toLocaleDateString("id-ID"), ...qValues];
    });
    const csv = [headers, ...rows].map(row => row.map(v => `"${v}"`).join(",")).join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=survey_aidurino.csv");
    return res.send("\uFEFF" + csv); // BOM untuk Excel Indonesia
  } catch (error) {
    console.error("ADMIN EXPORT ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan saat export" });
  }
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));