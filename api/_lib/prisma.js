const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");

/**
 * Membangun konfigurasi Pool pg yang kompatibel penuh dengan:
 * - Supabase Supavisor Pooler (port 5432 / 6543) & Railway / Neon
 * - PostgreSQL lokal (localhost tanpa SSL)
 * - Mencegah ?sslmode=require menimpa rejectUnauthorized:false pada pg v8.20+
 */
function buildPgPoolConfig(rawUrl) {
  const connectionStr = String(rawUrl || "").trim();
  if (!connectionStr) {
    return { connectionString: connectionStr };
  }

  try {
    const parsed = new URL(connectionStr);
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("channel_binding");
    const isLocal = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);

    return {
      connectionString: parsed.toString(),
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: parseInt(process.env.DB_POOL_MAX || "5", 10),
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
      keepAlive: true,
    };
  } catch {
    return {
      connectionString: connectionStr,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
    };
  }
}

function classifyDbError(err) {
  const msg = String(err?.message || "");
  const code = String(err?.code || "");

  if (
    /tenant or user not found|eauthquery|connection to database not available/i.test(msg)
  ) {
    return "Project database Supabase sedang PAUSED (otomatis tidur setelah tidak aktif >7 hari di Free Tier). Buka https://supabase.com/dashboard -> pilih project -> klik Restore Project.";
  }
  if (/maxclientsinsessionmode|max clients reached/i.test(msg)) {
    return "Batas koneksi Session Pooler Supabase penuh. Gunakan port 6543 atau kurangi koneksi aktif.";
  }
  if (code === "ETIMEDOUT" || /timeout/i.test(msg)) {
    return "Koneksi ke server database timeout (cek koneksi internet/firewall port 5432 atau status project Supabase).";
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return "Hostname database tidak ditemukan (DNS gagal me-resolve host database).";
  }
  if (code === "ECONNREFUSED") {
    return "Koneksi ditolak oleh host database (pastikan layanan PostgreSQL aktif).";
  }
  if (/password authentication failed/i.test(msg)) {
    return "Autentikasi password database gagal (periksa DATABASE_URL di server/.env).";
  }
  return msg ? msg.slice(0, 180) : "Database unreachable";
}

let prisma;

function getPrisma() {
  if (!prisma) {
    const adapter = new PrismaPg(buildPgPoolConfig(process.env.DATABASE_URL));
    prisma = new PrismaClient({ adapter });
  }
  return prisma;
}

module.exports = { getPrisma, buildPgPoolConfig, classifyDbError };
