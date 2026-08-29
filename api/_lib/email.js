const nodemailer = require("nodemailer");

/*
  Konfigurasi email transporter.
  Gunakan Gmail + App Password.
*/
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

async function sendEmail(to, subject, htmlContent) {
  return transporter.sendMail({
    from: `"AiDunode" <${process.env.EMAIL_USER}>`,
    to,
    subject,
    html: htmlContent,
  });
}

module.exports = { sendEmail };
