-- Add timestamps to User safely on existing rows
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Deduplicate SurveyResponse per userId (keep earliest submission) before adding UNIQUE constraint
DELETE FROM "SurveyResponse" a
USING "SurveyResponse" b
WHERE a.id > b.id AND a."userId" = b."userId";

-- Update Foreign Keys to ON DELETE CASCADE
ALTER TABLE "ChatSession" DROP CONSTRAINT IF EXISTS "ChatSession_userId_fkey";
ALTER TABLE "ChatSession"
  ADD CONSTRAINT "ChatSession_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SurveyResponse" DROP CONSTRAINT IF EXISTS "SurveyResponse_userId_fkey";
ALTER TABLE "SurveyResponse"
  ADD CONSTRAINT "SurveyResponse_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Indexes & Unique Constraints
CREATE INDEX IF NOT EXISTS "User_resetToken_idx" ON "User"("resetToken");
CREATE INDEX IF NOT EXISTS "ChatSession_userId_updatedAt_idx" ON "ChatSession"("userId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "ChatMessage_sessionId_createdAt_idx" ON "ChatMessage"("sessionId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "SurveyResponse_userId_key" ON "SurveyResponse"("userId");
