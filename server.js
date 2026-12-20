const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { buildPgPoolConfig, classifyDbError } = require("./api/_lib/prisma");

const { sendEmail, getActiveEmailProvider } = require("./api/_lib/email");
const {
  hashResetToken,
  securityHeaders,
  getClientIp,
  createRateLimiter,
  isOriginAllowed,
} = require("./api/_lib/security");
const {
  sanitizeChatMessages,
  getFriendlyAiError,
  callGroqWithRetry,
  streamGroqWithRetry,
} = require("./api/_lib/groqStream");

const app = express();
const PORT = process.env.PORT || 5000;

// Percayai reverse proxy pertama (Railway / Vercel / Nginx) agar IP rate-limiter akurat
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(securityHeaders);

const adapter = new PrismaPg(buildPgPoolConfig(process.env.DATABASE_URL));

const prisma = new PrismaClient({
  adapter,
});

/* ═══════════════════════════════════════════════════════════
   DATABASE INTEGRITY AUTO-SYNC (IDEMPOTENT)
═══════════════════════════════════════════════════════════ */
async function ensureDbSchemaIntegrity() {
  if (!process.env.DATABASE_URL || process.env.SKIP_DB_ENSURE === "true") return;
  try {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;`
    );
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;`
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM "SurveyResponse" a USING "SurveyResponse" b WHERE a.id > b.id AND a."userId" = b."userId";`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "User_resetToken_idx" ON "User"("resetToken");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "ChatSession_userId_updatedAt_idx" ON "ChatSession"("userId", "updatedAt" DESC);`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "ChatMessage_sessionId_createdAt_idx" ON "ChatMessage"("sessionId", "createdAt");`
    );
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX IF NOT EXISTS "SurveyResponse_userId_key" ON "SurveyResponse"("userId");`
    );
    console.log("DB INTEGRITY: kolom, indeks, dan unique constraint terverifikasi.");
  } catch (e) {
    console.warn("DB INTEGRITY CHECK SKIPPED:", e.message);
  }
}

/* ═══════════════════════════════════════════════════════════
   JWT & AUTHENTICATION HELPERS
═══════════════════════════════════════════════════════════ */
const JWT_SECRET =
  process.env.JWT_SECRET ||
  (() => {
    console.warn(
      "WARNING: JWT_SECRET belum diset di environment. Menggunakan derived secret dari konfigurasi server."
    );
    return crypto
      .createHmac("sha256", "aidunode-jwt-fallback-v2")
      .update(process.env.DATABASE_URL || process.env.GROQ_API_KEY || "aidunode-local-dev")
      .digest("hex");
  })();

function signUserToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email, role: "user" },
    JWT_SECRET,
    { expiresIn: "30d" }
  );
}

function signAdminToken(admin) {
  return jwt.sign(
    { adminId: admin.id, email: admin.email, role: "admin" },
    JWT_SECRET,
    { expiresIn: "8h" }
  );
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getFrontendUrl(req) {
  if (process.env.FRONTEND_URL) {
    const firstUrl = process.env.FRONTEND_URL.split(",")[0].trim();
    if (firstUrl) return firstUrl.replace(/\/+$/, "");
  }
  const origin = req?.headers?.origin;
  if (origin && /^https?:\/\//i.test(origin) && isOriginAllowed(origin, allowedOrigins)) {
    return origin.replace(/\/+$/, "");
  }
  return "http://localhost:3000";
}

/**
 * Middleware autentikasi WAJIB untuk seluruh endpoint pengguna privat.
 */
function requireUser(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Sesi login diperlukan. Silakan masuk kembali.",
    });
  }
  try {
    const decoded = jwt.verify(auth.slice(7), JWT_SECRET);
    if (!decoded.userId) {
      return res.status(403).json({
        success: false,
        message: "Token pengguna tidak valid",
      });
    }
    req.user = { id: Number(decoded.userId), email: decoded.email };
    next();
  } catch {
    return res.status(401).json({
      success: false,
      message: "Sesi login telah berakhir, silakan masuk kembali",
    });
  }
}

/**
 * Middleware autentikasi WAJIB khusus Admin.
 */
function verifyAdmin(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  try {
    const decoded = jwt.verify(auth.slice(7), JWT_SECRET);
    if (!decoded.adminId) {
      return res.status(403).json({ success: false, message: "Akses khusus admin" });
    }
    req.admin = decoded;
    next();
  } catch {
    return res.status(401).json({ success: false, message: "Token tidak valid" });
  }
}

/* ═══════════════════════════════════════════════════════════
   CORS & RATE LIMITING
═══════════════════════════════════════════════════════════ */
const envFrontendOrigins = (process.env.FRONTEND_URL || "")
  .split(",")
  .map((u) => u.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:8081",
  "http://localhost:19006",
  "https://aidunode-production.up.railway.app",
  "https://aidunode-server-production.up.railway.app",
  "https://aidurino.vercel.app",
  "https://www.aidunode.com",
  "https://aidunode.com",
  "https://www.aidurino.com",
  "https://aidurino.com",
  ...envFrontendOrigins,
];

app.use(
  cors({
    origin: function (origin, callback) {
      if (isOriginAllowed(origin, allowedOrigins)) {
        return callback(null, true);
      }
      return callback(new Error("Origin tidak diizinkan oleh CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));

const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: "Terlalu banyak permintaan ke server. Harap tunggu sebentar.",
});

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: "Terlalu banyak percobaan autentikasi. Silakan coba lagi dalam beberapa menit.",
});

const resetLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Terlalu banyak permintaan reset password. Coba lagi dalam 15 menit.",
});

const chatLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
  message: "🕐 Kamu mengirim pesan terlalu cepat. Tunggu sebentar sebelum bertanya lagi.",
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${getClientIp(req)}`),
});

app.use("/api", apiLimiter);

/* ═══════════════════════════════════════════════════════════
   ROOT & HEALTHCHECK
═══════════════════════════════════════════════════════════ */
app.get("/", (req, res) => res.send("Backend AiDunode berjalan"));

app.get("/api/health", async (req, res) => {
  const started = Date.now();
  try {
    await prisma.$queryRawUnsafe("SELECT 1");
    return res.status(200).json({
      status: "ok",
      db: "connected",
      dbLatencyMs: Date.now() - started,
      emailProvider: getActiveEmailProvider(),
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error("HEALTHCHECK DB ERROR:", err.code || "", err.message);
    return res.status(503).json({
      status: "degraded",
      db: "disconnected",
      error: "Database unreachable",
      hint: classifyDbError(err),
      emailProvider: getActiveEmailProvider(),
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  }
});

/* ═══════════════════════════════════════════════════════════
   AUTH — USER
═══════════════════════════════════════════════════════════ */

// Register
app.post("/api/register", authLimiter, async (req, res) => {
  try {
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
        createdAt: newUser.createdAt,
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
app.post("/api/login", authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: "Email dan password wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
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

    const token = signUserToken(user);

    return res.status(200).json({
      success: true,
      message: "Login berhasil",
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt,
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

/* ═══════════════════════════════════════════════════════════
   USER PROFILE & ACCOUNT MANAGEMENT
═══════════════════════════════════════════════════════════ */

// Ambil profil terbaru user yang sedang login
app.get("/api/user/me", requireUser, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, email: true, createdAt: true, updatedAt: true },
    });
    if (!user) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }
    return res.json({ success: true, user });
  } catch (error) {
    console.error("GET ME ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Gagal memuat profil" });
  }
});

// Ubah nama lengkap profil
app.patch("/api/user/profile", requireUser, async (req, res) => {
  try {
    const { name } = req.body || {};
    if (typeof name !== "string" || name.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: "Nama lengkap minimal 2 karakter",
      });
    }

    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data: { name: name.trim() },
      select: { id: true, name: true, email: true, createdAt: true },
    });

    const token = signUserToken(updated);

    return res.json({
      success: true,
      message: "Profil berhasil diperbarui",
      token,
      user: updated,
    });
  } catch (error) {
    console.error("UPDATE PROFILE ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Gagal memperbarui profil" });
  }
});

// Ganti password akun
app.put("/api/user/password", requireUser, authLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (
      typeof currentPassword !== "string" ||
      typeof newPassword !== "string" ||
      !currentPassword ||
      !newPassword
    ) {
      return res.status(400).json({
        success: false,
        message: "Password saat ini dan password baru wajib diisi",
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Password baru minimal 6 karakter",
      });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Password saat ini salah",
      });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({
        success: false,
        message: "Password baru tidak boleh sama dengan password lama",
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiration: null,
      },
    });

    return res.json({
      success: true,
      message: "Password berhasil diperbarui",
    });
  } catch (error) {
    console.error("CHANGE PASSWORD ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Gagal mengubah password" });
  }
});

// Hapus akun permanen (memerlukan verifikasi password)
app.delete("/api/user/account", requireUser, authLimiter, async (req, res) => {
  try {
    const { password } = req.body || {};
    if (typeof password !== "string" || !password) {
      return res.status(400).json({
        success: false,
        message: "Masukkan password kamu untuk mengonfirmasi penghapusan akun",
      });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) {
      return res.status(404).json({ success: false, message: "Pengguna tidak ditemukan" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Password salah. Penghapusan akun dibatalkan.",
      });
    }

    await prisma.$transaction([
      prisma.chatMessage.deleteMany({
        where: { session: { userId: user.id } },
      }),
      prisma.chatSession.deleteMany({
        where: { userId: user.id },
      }),
      prisma.surveyResponse.deleteMany({
        where: { userId: user.id },
      }),
      prisma.user.delete({
        where: { id: user.id },
      }),
    ]);

    return res.json({
      success: true,
      message: "Akun beserta seluruh data terkait telah dihapus permanen",
    });
  } catch (error) {
    console.error("DELETE ACCOUNT ERROR:", error.message);
    return res.status(500).json({ success: false, message: "Gagal menghapus akun" });
  }
});

/* ═══════════════════════════════════════════════════════════
   CHAT HISTORY — Session & Message persistence (PROTECTED)
═══════════════════════════════════════════════════════════ */

// Buat sesi baru
app.post("/api/chat/sessions", requireUser, async (req, res) => {
  try {
    const { userId, title } = req.body || {};
    const uid = userId !== undefined ? parseInt(userId, 10) : req.user.id;
    if (isNaN(uid)) {
      return res.status(400).json({ success: false, message: "userId wajib berupa angka valid" });
    }
    if (req.user.id !== uid) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const cleanTitle =
      typeof title === "string" && title.trim()
        ? title.trim().slice(0, 60)
        : "Percakapan baru";

    const session = await prisma.chatSession.create({
      data: { userId: req.user.id, title: cleanTitle },
    });
    return res.status(201).json({ success: true, session });
  } catch (e) {
    console.error("CREATE SESSION ERROR:", e.message);
    return res.status(500).json({ success: false, message: "Gagal membuat sesi" });
  }
});

// Ambil daftar sesi user
app.get("/api/chat/sessions", requireUser, async (req, res) => {
  try {
    const uid = req.query.userId !== undefined ? parseInt(req.query.userId, 10) : req.user.id;
    if (isNaN(uid)) {
      return res.status(400).json({ success: false, message: "userId wajib berupa angka valid" });
    }
    if (req.user.id !== uid) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const sessions = await prisma.chatSession.findMany({
      where: { userId: req.user.id },
      orderBy: { updatedAt: "desc" },
      take: 30,
      select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    return res.status(200).json({ success: true, sessions });
  } catch (e) {
    console.error("GET SESSIONS ERROR:", e.message);
    return res.status(500).json({ success: false, message: "Gagal mengambil sesi" });
  }
});

// Ambil pesan dalam sesi
app.get("/api/chat/sessions/:id/messages", requireUser, async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    if (isNaN(sessionId)) {
      return res.status(400).json({ success: false, message: "ID sesi tidak valid" });
    }

    const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (!session) {
      return res.status(404).json({ success: false, message: "Sesi tidak ditemukan" });
    }
    if (session.userId !== req.user.id) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const messages = await prisma.chatMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: "asc" },
    });
    return res.status(200).json({ success: true, messages });
  } catch (e) {
    console.error("GET MESSAGES ERROR:", e.message);
    return res.status(500).json({ success: false, message: "Gagal mengambil pesan" });
  }
});

// Simpan pesan ke sesi + update judul sesi jika masih default
app.post("/api/chat/sessions/:id/messages", requireUser, async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    if (isNaN(sessionId)) {
      return res.status(400).json({ success: false, message: "ID sesi tidak valid" });
    }

    const { role, content } = req.body || {};
    if (
      !["user", "assistant"].includes(role) ||
      typeof content !== "string" ||
      !content.trim()
    ) {
      return res
        .status(400)
        .json({ success: false, message: "role (user/assistant) & content wajib diisi" });
    }

    const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (!session) {
      return res.status(404).json({ success: false, message: "Sesi tidak ditemukan" });
    }
    if (session.userId !== req.user.id) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const msg = await prisma.chatMessage.create({
      data: { sessionId, role, content },
    });

    const updateData = { updatedAt: new Date() };
    if (role === "user" && session.title === "Percakapan baru") {
      updateData.title = content.trim().slice(0, 60);
    }
    await prisma.chatSession.update({
      where: { id: sessionId },
      data: updateData,
    });

    return res.status(201).json({ success: true, message: msg });
  } catch (e) {
    console.error("SAVE MESSAGE ERROR:", e.message);
    return res.status(500).json({ success: false, message: "Gagal menyimpan pesan" });
  }
});

// Hapus sesi
app.delete("/api/chat/sessions/:id", requireUser, async (req, res) => {
  try {
    const sessionId = parseInt(req.params.id, 10);
    if (isNaN(sessionId)) {
      return res.status(400).json({ success: false, message: "ID sesi tidak valid" });
    }

    const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (!session) {
      return res.status(404).json({ success: false, message: "Sesi tidak ditemukan" });
    }
    if (session.userId !== req.user.id) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    await prisma.chatMessage.deleteMany({ where: { sessionId } });
    await prisma.chatSession.delete({ where: { id: sessionId } });
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error("DELETE SESSION ERROR:", e.message);
    return res.status(500).json({ success: false, message: "Gagal menghapus sesi" });
  }
});

/* ═══════════════════════════════════════════════════════════
   CHAT AI — Non-Streaming & SSE Streaming (PROTECTED)
═══════════════════════════════════════════════════════════ */

app.post("/api/chat", requireUser, chatLimiter, async (req, res) => {
  try {
    const { messages } = req.body || {};

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ success: false, message: "Messages array wajib diisi" });
    }

    const cleanedMessages = sanitizeChatMessages(messages);
    if (cleanedMessages.length === 0) {
      return res.status(400).json({ success: false, message: "Pesan tidak valid" });
    }

    const reply = await callGroqWithRetry(cleanedMessages);
    return res.status(200).json({ success: true, reply });
  } catch (error) {
    console.error("CHAT ERROR:", error?.response?.data?.error?.message || error?.message);
    return res.status(500).json({ success: false, message: getFriendlyAiError(error) });
  }
});

// Server-Sent Events (SSE) Streaming Chat
app.post("/api/chat/stream", requireUser, chatLimiter, async (req, res) => {
  const { messages } = req.body || {};

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ success: false, message: "Messages array wajib diisi" });
  }

  const cleanedMessages = sanitizeChatMessages(messages);
  if (cleanedMessages.length === 0) {
    return res.status(400).json({ success: false, message: "Pesan tidak valid" });
  }

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const abortController = new AbortController();
  let clientClosed = false;

  res.on("close", () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  });

  const sendSse = (payload) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const fullReply = await streamGroqWithRetry(cleanedMessages, {
      signal: abortController.signal,
      onDelta: (delta) => sendSse({ delta }),
    });

    if (!clientClosed && !res.writableEnded) {
      sendSse({ done: true, reply: fullReply });
      res.end();
    }
  } catch (error) {
    if (clientClosed || res.writableEnded) return;
    console.error("CHAT STREAM ERROR:", error?.response?.data?.error?.message || error?.message);
    sendSse({ error: getFriendlyAiError(error) });
    res.end();
  }
});

/* ═══════════════════════════════════════════════════════════
   PASSWORD RESET (SHA-256 HASHED TOKEN)
═══════════════════════════════════════════════════════════ */

// Forgot Password
app.post("/api/forgot-password", resetLimiter, async (req, res) => {
  try {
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
});

// Reset Password
app.post("/api/reset-password/:token", resetLimiter, async (req, res) => {
  try {
    const { token } = req.params;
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

    // Cari berdasarkan hash SHA-256 (utama) atau fallback token lama yang belum kadaluarsa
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
});

/* ═══════════════════════════════════════════════════════════
   SURVEY — USER (PROTECTED & RACE-SAFE)
═══════════════════════════════════════════════════════════ */

// Cek apakah user sudah mengisi survey
app.get("/api/survey/check/:userId", requireUser, async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (isNaN(userId)) {
      return res.status(400).json({ success: false, message: "userId tidak valid" });
    }
    if (req.user.id !== userId) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const existing = await prisma.surveyResponse.findUnique({ where: { userId } });
    return res.json({ hasSubmitted: !!existing, data: existing || null });
  } catch (error) {
    console.error("SURVEY CHECK ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Submit jawaban survey
app.post("/api/survey", requireUser, async (req, res) => {
  try {
    const { userId, answers, profile } = req.body || {};
    const uid = userId !== undefined ? parseInt(userId, 10) : req.user.id;

    if (
      isNaN(uid) ||
      !answers ||
      typeof answers !== "object" ||
      Array.isArray(answers)
    ) {
      return res.status(400).json({
        success: false,
        message: "userId dan answers wajib diisi dengan benar",
      });
    }

    if (req.user.id !== uid) {
      return res.status(403).json({ success: false, message: "Akses ditolak" });
    }

    const normalizedAnswers = {};
    for (let i = 1; i <= 80; i++) {
      const key = `q${i}`;
      const numVal = Number(answers[key]);
      if (![1, 2, 4, 5].includes(numVal)) {
        return res.status(400).json({
          success: false,
          message: `Jawaban pertanyaan Q${i} belum diisi atau tidak valid`,
        });
      }
      normalizedAnswers[key] = numVal;
    }

    const existing = await prisma.surveyResponse.findUnique({ where: { userId: uid } });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: "Kamu sudah mengisi kuisioner ini",
      });
    }

    const cleanProfile =
      profile && typeof profile === "object" && !Array.isArray(profile)
        ? {
            nama: String(profile.nama || "").trim(),
            umur: String(profile.umur || "").trim(),
            kampus: String(profile.kampus || "").trim(),
            pendidikan: String(profile.pendidikan || "").trim(),
            semester: String(profile.semester || "").trim(),
          }
        : null;

    const response = await prisma.surveyResponse.create({
      data: { userId: uid, answers: normalizedAnswers, profile: cleanProfile },
    });
    return res.status(201).json({ success: true, data: response });
  } catch (error) {
    // Tangkap race condition dari UNIQUE constraint SurveyResponse.userId (P2002)
    if (error?.code === "P2002") {
      return res.status(400).json({
        success: false,
        message: "Kamu sudah mengisi kuisioner ini",
      });
    }
    console.error("SURVEY SUBMIT ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan saat menyimpan" });
  }
});

/* ═══════════════════════════════════════════════════════════
   ADMIN — AUTH & DASHBOARD
═══════════════════════════════════════════════════════════ */

// Admin login
app.post("/api/admin/login", authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: "Email dan password wajib diisi",
      });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const admin = await prisma.admin.findUnique({ where: { email: normalizedEmail } });
    if (!admin) {
      return res.status(401).json({ success: false, message: "Email atau password salah" });
    }

    const valid = await bcrypt.compare(password, admin.password);
    if (!valid) {
      return res.status(401).json({ success: false, message: "Email atau password salah" });
    }

    const token = signAdminToken(admin);
    return res.json({
      success: true,
      token,
      admin: { id: admin.id, name: admin.name, email: admin.email },
    });
  } catch (error) {
    console.error("ADMIN LOGIN ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Ambil semua respons survey
app.get("/api/admin/survey", verifyAdmin, async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const where = {};
    if (startDate || endDate) {
      const createdAt = {};
      if (startDate) {
        const sd = new Date(startDate);
        if (!isNaN(sd.getTime())) createdAt.gte = sd;
      }
      if (endDate) {
        const ed = new Date(`${endDate}T23:59:59.999`);
        if (!isNaN(ed.getTime())) createdAt.lte = ed;
      }
      if (Object.keys(createdAt).length > 0) where.createdAt = createdAt;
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

    const stats = {};
    const totalQ = 80;
    for (let i = 1; i <= totalQ; i++) {
      const key = `q${i}`;
      const values = responses
        .map((r) => (r.answers && typeof r.answers === "object" ? Number(r.answers[key]) : NaN))
        .filter((v) => [1, 2, 4, 5].includes(v));
      const dist = { 1: 0, 2: 0, 4: 0, 5: 0 };
      values.forEach((v) => {
        dist[v]++;
      });
      const sum = values.reduce((a, b) => a + b, 0);
      stats[key] = {
        count: values.length,
        average: values.length > 0 ? (sum / values.length).toFixed(2) : "0.00",
        distribution: dist,
      };
    }
    return res.json({ success: true, total: responses.length, stats });
  } catch (error) {
    console.error("ADMIN STATS ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan" });
  }
});

// Export CSV
app.get("/api/admin/survey/export", verifyAdmin, async (req, res) => {
  try {
    const responses = await prisma.surveyResponse.findMany({
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    });
    const totalQ = 80;
    const headers = [
      "No",
      "Nama Akun",
      "Email",
      "Nama Responden",
      "Umur",
      "Kampus",
      "Pendidikan",
      "Semester",
      "Tanggal",
      ...Array.from({ length: totalQ }, (_, i) => `Q${i + 1}`),
    ];

    const escapeCsvCell = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

    const rows = responses.map((r, idx) => {
      const prof = r.profile && typeof r.profile === "object" ? r.profile : {};
      const ans = r.answers && typeof r.answers === "object" ? r.answers : {};
      const qValues = Array.from({ length: totalQ }, (_, i) => ans[`q${i + 1}`] ?? "");
      return [
        idx + 1,
        r.user?.name || "-",
        r.user?.email || "-",
        prof.nama || r.user?.name || "-",
        prof.umur || "",
        prof.kampus || "",
        prof.pendidikan || "",
        prof.semester || "",
        new Date(r.createdAt).toLocaleDateString("id-ID"),
        ...qValues,
      ];
    });

    const csv = [headers, ...rows]
      .map((row) => row.map(escapeCsvCell).join(","))
      .join("\n");

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=survey_AiDuNode.csv");
    return res.send("\uFEFF" + csv);
  } catch (error) {
    console.error("ADMIN EXPORT ERROR:", error);
    return res.status(500).json({ success: false, message: "Terjadi kesalahan saat export" });
  }
});

// Hapus data responden
app.delete("/api/admin/survey/:id", verifyAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ success: false, message: "ID tidak valid" });
    }
    const existing = await prisma.surveyResponse.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: "Data responden tidak ditemukan" });
    }
    await prisma.surveyResponse.delete({ where: { id } });
    return res.json({ success: true, message: "Data responden berhasil dihapus" });
  } catch (error) {
    console.error("ADMIN DELETE SURVEY ERROR:", error);
    return res.status(500).json({ success: false, message: "Gagal menghapus data" });
  }
});

if (require.main === module) {
  ensureDbSchemaIntegrity().finally(() => {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  });
}

module.exports = app;
