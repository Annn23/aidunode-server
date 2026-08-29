const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");

/*
  Singleton Prisma Client untuk Vercel Serverless Functions.
  Di-reuse antar invocations selama container masih warm.
*/
let prisma;

function getPrisma() {
  if (!prisma) {
    const adapter = new PrismaPg({
      connectionString: process.env.DATABASE_URL,
    });

    prisma = new PrismaClient({
      adapter,
    });
  }

  return prisma;
}

module.exports = { getPrisma };
