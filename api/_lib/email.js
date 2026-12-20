const nodemailer = require("nodemailer");
const axios = require("axios");

function htmlToPlainText(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function getActiveEmailProvider() {
  if (process.env.RESEND_API_KEY) return "resend";
  if (process.env.BREVO_API_KEY) return "brevo";
  if (process.env.SMTP_HOST) return "smtp";
  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) return "gmail";
  return "unconfigured";
}

let cachedTransporter = null;
function getNodemailerTransporter() {
  if (cachedTransporter) return cachedTransporter;

  if (process.env.SMTP_HOST) {
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    cachedTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE === "true" || port === 465,
      auth: {
        user: process.env.SMTP_USER || process.env.EMAIL_USER,
        pass: process.env.SMTP_PASS || process.env.EMAIL_PASS,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  return cachedTransporter;
}

/**
 * Pengirim email transaksional multi-provider:
 * 1. Resend HTTP API (RESEND_API_KEY) — direkomendasikan untuk produksi & domain kampus
 * 2. Brevo HTTP API (BREVO_API_KEY)
 * 3. Custom SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS)
 * 4. Gmail App Password fallback (EMAIL_USER, EMAIL_PASS)
 */
async function sendEmail(to, subject, htmlContent) {
  const plainText = htmlToPlainText(htmlContent);
  const fromAddress =
    process.env.EMAIL_FROM ||
    `"AiDunode" <${process.env.EMAIL_USER || "noreply@aidunode.com"}>`;

  // 1. Resend Transactional API
  if (process.env.RESEND_API_KEY) {
    const res = await axios.post(
      "https://api.resend.com/emails",
      {
        from: fromAddress,
        to: Array.isArray(to) ? to : [to],
        subject,
        html: htmlContent,
        text: plainText,
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        timeout: 15000,
      }
    );
    return res.data;
  }

  // 2. Brevo (Sendinblue) Transactional API
  if (process.env.BREVO_API_KEY) {
    const senderEmail =
      process.env.EMAIL_FROM_ADDRESS || process.env.EMAIL_USER || "noreply@aidunode.com";
    const senderName = process.env.EMAIL_FROM_NAME || "AiDunode";
    const res = await axios.post(
      "https://api.brevo.com/v3/smtp/email",
      {
        sender: { name: senderName, email: senderEmail },
        to: (Array.isArray(to) ? to : [to]).map((email) => ({ email })),
        subject,
        htmlContent,
        textContent: plainText,
      },
      {
        headers: {
          "api-key": process.env.BREVO_API_KEY,
          "Content-Type": "application/json",
        },
        timeout: 15000,
      }
    );
    return res.data;
  }

  // 3 & 4. Custom SMTP / Gmail Fallback
  const transporter = getNodemailerTransporter();
  return transporter.sendMail({
    from: fromAddress,
    replyTo: process.env.EMAIL_REPLY_TO || process.env.EMAIL_USER,
    to,
    subject,
    text: plainText,
    html: htmlContent,
  });
}

module.exports = { sendEmail, getActiveEmailProvider, htmlToPlainText };
