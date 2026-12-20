const {
  sanitizeChatMessages,
  getFriendlyAiError,
  callGroqWithRetry,
} = require("./_lib/groqStream");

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
    const { messages } = req.body || {};

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Messages array wajib diisi",
      });
    }

    const cleaned = sanitizeChatMessages(messages);
    if (cleaned.length === 0) {
      return res.status(400).json({ success: false, message: "Pesan tidak valid" });
    }

    const reply = await callGroqWithRetry(cleaned);
    return res.status(200).json({ success: true, reply });
  } catch (error) {
    console.error("CHAT ERROR:", error?.response?.data?.error?.message || error?.message);
    return res.status(500).json({
      success: false,
      message: getFriendlyAiError(error),
    });
  }
};
