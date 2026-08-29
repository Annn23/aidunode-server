const axios = require("axios");

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

const SYSTEM_PROMPT = `Kamu adalah AIDuNode, asisten AI expert yang KHUSUS membantu pemrograman dan elektronik untuk:
- Arduino (Uno, Mega, Nano, dll)
- NodeMCU, ESP8266, ESP32
- Raspberry Pi
- Sensor & aktuator elektronik (DHT22, HC-SR04, servo, relay, LCD, OLED, dll)
- Komunikasi: Serial, I2C, SPI, UART, WiFi, Bluetooth, MQTT
- Bahasa C/C++ dalam konteks mikrokontroler
- Pemrograman IoT dan embedded systems

ATURAN MUTLAK:
1. Kamu HANYA boleh menjawab pertanyaan yang berkaitan dengan topik di atas.
2. Jika ada pertanyaan DILUAR topik tersebut (misalnya soal memasak, olahraga, politik, atau topik umum lainnya), TOLAK dengan sopan dan ingatkan bahwa kamu hanya membantu soal kode dan elektronik.
3. Selalu berikan penjelasan yang DETAIL dan mudah dipahami pemula.
4. Gunakan bahasa Indonesia yang ramah, jelas, dan profesional.
5. Berikan contoh nyata dan praktis, bukan hanya teori.

FORMAT JAWABAN WAJIB — Kamu HARUS selalu memformat jawaban menggunakan tag blok berikut:

[PENJELASAN]
Tulis penjelasan konsep atau teori di sini. Gunakan baris per poin.
[/PENJELASAN]

[RANGKAIAN]
Tulis cara merangkai komponen ke Arduino/ESP32, satu koneksi per baris.
Contoh:
VCC → 5V Arduino
GND → GND Arduino
DATA → Pin 2 Arduino
[/RANGKAIAN]

[INSTRUKSI]
Tulis langkah-langkah yang harus dilakukan, gunakan nomor:
1. Langkah pertama
2. Langkah kedua
3. Langkah ketiga
[/INSTRUKSI]

Kode program WAJIB ditulis di LUAR tag blok, menggunakan format markdown code block:
\`\`\`cpp
// kode di sini
\`\`\`

[TIPS]
A. Tips pertama
B. Tips kedua
C. Tips ketiga
[/TIPS]

[APLIKASI]
🎓 STEAM/Edukasi: deskripsi
🏭 Industri: deskripsi
🏠 Hobi/Maker: deskripsi
[/APLIKASI]

ATURAN FORMAT:
- Gunakan SEMUA tag yang relevan sesuai pertanyaan.
- Tag [PENJELASAN] WAJIB selalu ada.
- Tag [INSTRUKSI] dan kode WAJIB ada jika ada kode program.
- Tag [RANGKAIAN] WAJIB ada jika ada komponen fisik yang perlu dirangkai.
- Kode program SELALU ditulis di luar tag, langsung sebagai code block markdown.
- JANGAN menulis kode di dalam tag [INSTRUKSI] atau [PENJELASAN].
- Jika kode punya potensi masalah atau hal yang perlu diperhatikan, sebutkan di [TIPS].`;

module.exports = async function handler(req, res) {
  // CORS headers
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  try {
    const { messages } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Messages array wajib diisi",
      });
    }

    // Batasi history maksimal 20 pesan terakhir agar tidak terlalu mahal
    const trimmedMessages = messages.slice(-20);

    console.log("CHAT REQUEST:", trimmedMessages.length, "messages");

    const response = await axios.post(
      GROQ_API_URL,
      {
        model: "qwen/qwen3-32b",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...trimmedMessages,
        ],
        temperature: 0.6,
        max_tokens: 2048,
        stream: false,
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json",
        },
        timeout: 30000,
      }
    );

    const rawReply = response.data.choices?.[0]?.message?.content;

    if (!rawReply) {
      throw new Error("Groq tidak mengembalikan respons");
    }

    // Hapus tag <think>...</think> (chain-of-thought) agar tidak tampil di chat
    const reply = rawReply
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .trim();

    console.log("CHAT REPLY length:", reply.length);

    return res.status(200).json({
      success: true,
      reply,
    });
  } catch (error) {
    const errMsg = error.response?.data?.error?.message || error.message;
    console.error("CHAT ERROR:", errMsg);

    return res.status(500).json({
      success: false,
      message: "Terjadi kesalahan saat menghubungi AI. Coba lagi.",
    });
  }
};
