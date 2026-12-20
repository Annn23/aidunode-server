const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const JWT_SECRET =
  process.env.JWT_SECRET ||
  crypto
    .createHmac("sha256", "aidunode-jwt-fallback-v2")
    .update(process.env.DATABASE_URL || process.env.GROQ_API_KEY || "aidunode-local-dev")
    .digest("hex");

function signUserToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email, role: "user" },
    JWT_SECRET,
    { expiresIn: "30d" }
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

function getFrontendUrl(req) {
  if (process.env.FRONTEND_URL) {
    const firstUrl = process.env.FRONTEND_URL.split(",")[0].trim();
    if (firstUrl) return firstUrl.replace(/\/+$/, "");
  }
  const origin = req?.headers?.origin;
  if (origin && /^https?:\/\//i.test(origin)) {
    return origin.replace(/\/+$/, "");
  }
  return "https://aidurino.vercel.app";
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

module.exports = {
  JWT_SECRET,
  signUserToken,
  escapeHtml,
  getFrontendUrl,
  EMAIL_REGEX,
};
