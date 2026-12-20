const crypto = require("crypto");

/**
 * Hash token reset password dengan SHA-256 sebelum disimpan ke database.
 */
function hashResetToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken || "")).digest("hex");
}

/**
 * Middleware HTTP Security Headers setara Helmet tanpa dependensi eksternal.
 */
function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  const proto = req.headers["x-forwarded-proto"];
  if (req.secure || proto === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

/**
 * Ambil IP klien secara akurat di balik proxy (Railway / Vercel / Cloudflare).
 */
function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

/**
 * Sliding-window in-memory Rate Limiter dengan pembersihan memori otomatis (.unref()).
 */
function createRateLimiter({
  windowMs = 60 * 1000,
  max = 60,
  message = "Terlalu banyak permintaan. Silakan tunggu sebentar lalu coba lagi.",
  keyGenerator,
} = {}) {
  const buckets = new Map();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of buckets.entries()) {
      const valid = timestamps.filter((ts) => now - ts < windowMs);
      if (valid.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, valid);
      }
    }
  }, Math.max(Math.min(windowMs, 60000), 10000));

  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }

  return function rateLimiterMiddleware(req, res, next) {
    if (req.method === "OPTIONS") return next();

    const now = Date.now();
    const key = keyGenerator ? keyGenerator(req) : getClientIp(req);
    const prev = buckets.get(key) || [];
    const recent = prev.filter((ts) => now - ts < windowMs);

    const remaining = Math.max(max - recent.length - 1, 0);
    const resetSec =
      recent.length > 0
        ? Math.ceil((recent[0] + windowMs - now) / 1000)
        : Math.ceil(windowMs / 1000);

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(recent.length >= max ? 0 : remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.max(resetSec, 1)));

    if (recent.length >= max) {
      res.setHeader("Retry-After", String(Math.max(resetSec, 1)));
      return res.status(429).json({
        success: false,
        message,
        retryAfterSeconds: Math.max(resetSec, 1),
      });
    }

    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}

/**
 * Validasi ketat CORS Origin dengan dukungan domain produksi, preview, & LAN lokal.
 */
function isOriginAllowed(origin, explicitOrigins = []) {
  if (!origin) return true; // Mobile native apps / server-to-server
  if (process.env.ALLOW_ALL_CORS === "true") return true;

  const clean = origin.trim().replace(/\/+$/, "");
  if (explicitOrigins.includes(clean)) return true;

  const trustedPatterns = [
    /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/i,
    /^https?:\/\/192\.168\.\d{1,3}\.\d{1,3}(:\d+)?$/i,
    /^https?:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/i,
    /^https:\/\/([a-z0-9-]+\.)?(aidunode\.com|aidurino\.com)$/i,
    /^https:\/\/aidunode(-[a-z0-9-]+)?\.up\.railway\.app$/i,
    /^https:\/\/aidurino(-[a-z0-9-]+)?\.vercel\.app$/i,
    /^https:\/\/aidunode(-[a-z0-9-]+)?\.vercel\.app$/i,
  ];

  return trustedPatterns.some((rx) => rx.test(clean));
}

module.exports = {
  hashResetToken,
  securityHeaders,
  getClientIp,
  createRateLimiter,
  isOriginAllowed,
};
