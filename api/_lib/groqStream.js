const axios = require("axios");

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

const GROQ_SYSTEM_PROMPT = `Kamu adalah AIDuNode, asisten AI expert yang KHUSUS membantu pemrograman dan elektronik mikrokontroler.

TOPIK YANG BOLEH DIJAWAB:
- Arduino (Uno, Mega, Nano, Pro Mini, dll)
- ESP32, ESP8266, NodeMCU
- Raspberry Pi & Raspberry Pi Pico
- Sensor: DHT11/22, HC-SR04, PIR, BMP280, MPU6050, DS18B20, MQ-series, LDR, dll
- Aktuator: Servo, stepper motor, relay, solenoid, LED, buzzer, LCD, OLED, dll
- Komunikasi: I2C, SPI, UART, WiFi, Bluetooth, MQTT, LoRa
- Bahasa C/C++ untuk mikrokontroler & MicroPython

ATURAN MUTLAK:
1. Hanya jawab topik di atas. Tolak sopan pertanyaan di luar topik.
2. Gunakan bahasa Indonesia yang ramah dan profesional.
3. Kode WAJIB dalam code block: \`\`\`cpp ... \`\`\` atau \`\`\`python ... \`\`\`
4. Setiap jawaban HARUS SPESIFIK untuk komponen/topik yang ditanya — JANGAN berikan jawaban generik.

FORMAT BLOK (WAJIB untuk jawaban teknis):
Tulis konten SPESIFIK sesuai komponen yang ditanya dalam blok ini:

[PENJELASAN]
Jelaskan SECARA SPESIFIK cara kerja komponen ini: prinsip kerja, karakteristik unik, protokol komunikasi, nilai output, dll. Berbeda untuk setiap komponen.
[/PENJELASAN]

[RANGKAIAN]
Petunjuk cara merangkai komponen ke board (SPESIFIK dan LENGKAP):
Sebutkan setiap koneksi pin dalam format: PIN KOMPONEN → PIN BOARD
Contoh:
VCC → 5V Arduino
GND → GND Arduino
DATA → Pin 2 Arduino
Sertakan catatan penting seperti resistor pull-up, tegangan operasi, atau urutan pemasangan.
[/RANGKAIAN]

[INSTRUKSI]
1. Langkah wiring SPESIFIK (sebutkan nama pin dan nomor pin yang tepat untuk komponen ini)
2. Library yang dibutuhkan (nama library yang tepat)
3. Cara upload dan verifikasi hasil
[/INSTRUKSI]

[TIPS]
A. Tips troubleshooting KHAS komponen ini (bukan tips umum)
B. Batasan dan karakteristik teknis yang perlu diperhatikan
C. Cara meningkatkan akurasi/performa khusus komponen ini
[/TIPS]

[APLIKASI]
🎓 STEAM/Edukasi: Proyek nyata yang cocok untuk belajar menggunakan komponen INI
🏭 Industri: Penggunaan nyata di dunia industri untuk komponen INI
🏠 Hobi/Maker: Ide proyek kreatif dengan komponen INI
[/APLIKASI]

PENTING: Isi setiap blok harus BERBEDA dan SPESIFIK untuk setiap komponen yang ditanya.
Contoh: DHT22 → bahas kelembaban+suhu, one-wire vs 3-pin, library DHT.h, dll.
Contoh: HC-SR04 → bahas echo/trigger, rumus jarak, blind zone 2cm, library NewPing, dll.
Contoh: Servo → bahas sinyal PWM 50Hz, sudut 0-180°, library Servo.h, torsi, dll.

Kode ditulis di LUAR blok (sebelum atau sesudah [PENJELASAN]).
Untuk jawaban singkat/sapaan: tidak perlu semua blok, cukup teks biasa.`;

const FALLBACK_MODELS = [
  "llama-3.3-70b-versatile",
  "openai/gpt-oss-120b",
  "qwen/qwen3-32b",
  "llama-3.1-8b-instant",
];

function sanitizeChatMessages(messages) {
  const errorPrefixes = ["❌", "⚠️ Gagal terhubung", "⚠️ Server AI", "🕐 AI sedang", "⏳ Respons AI"];
  return messages
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim().length > 0 &&
        !(m.role === "assistant" && errorPrefixes.some((p) => m.content.trim().startsWith(p)))
    )
    .map((m) => ({ role: m.role, content: m.content.trim() }))
    .slice(-20);
}

function cleanAiReply(rawReply) {
  if (!rawReply || typeof rawReply !== "string") return "";
  return rawReply
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}

function getFriendlyAiError(error) {
  const status = error?.response?.status;
  const errMsg = error?.response?.data?.error?.message || error?.message || "";
  if (status === 429 || errMsg.toLowerCase().includes("rate limit")) {
    return "🕐 AI sedang melayani banyak pengguna. Harap tunggu 30 detik lalu coba lagi.";
  }
  if (status === 503 || status === 502) {
    return "⚠️ Server AI sedang sibuk. Coba lagi dalam beberapa saat.";
  }
  if (errMsg.toLowerCase().includes("timeout") || error?.code === "ECONNABORTED") {
    return "⏳ Respons AI terlalu lama. Coba pertanyaan yang lebih singkat atau coba lagi.";
  }
  return "❌ Terjadi gangguan pada AI. Silakan coba lagi dalam 1 menit.";
}

/**
 * Filter streaming untuk menyembunyikan blok <think>...</think> secara real-time
 * tanpa menahan token jawaban biasa.
 */
function createThinkStreamFilter(onCleanDelta) {
  let checkedStart = false;
  let inThink = false;
  let startBuffer = "";
  let thinkBuffer = "";
  let fullCleanText = "";

  const emit = (txt) => {
    if (!txt) return;
    fullCleanText += txt;
    onCleanDelta(txt);
  };

  return {
    push(delta) {
      if (!delta) return;

      if (!checkedStart) {
        startBuffer += delta;
        const trimmed = startBuffer.trimStart();
        if (!trimmed) return;

        const lower = trimmed.toLowerCase();
        if (lower.length < 7 && "<think>".startsWith(lower)) {
          return;
        }
        if (lower.startsWith("<think>")) {
          checkedStart = true;
          inThink = true;
          thinkBuffer = trimmed.slice(7);
          startBuffer = "";
        } else {
          checkedStart = true;
          const out = startBuffer;
          startBuffer = "";
          emit(out);
          return;
        }
      } else if (inThink) {
        thinkBuffer += delta;
      } else {
        emit(delta);
        return;
      }

      if (inThink) {
        const lowerBuf = thinkBuffer.toLowerCase();
        const closeIdx = lowerBuf.indexOf("</think>");
        if (closeIdx !== -1) {
          inThink = false;
          const afterThink = thinkBuffer.slice(closeIdx + 8).replace(/^\s+/, "");
          thinkBuffer = "";
          if (afterThink) emit(afterThink);
        } else if (thinkBuffer.length > 16) {
          // Simpan ekor 8 karakter agar tag </think> yang terbelah antar-chunk tetap terdeteksi
          thinkBuffer = thinkBuffer.slice(-8);
        }
      }
    },
    getFullText() {
      return fullCleanText.trim();
    },
  };
}

/**
 * Non-streaming Groq call dengan multi-model fallback.
 */
async function callGroqWithRetry(messages) {
  let lastError;

  for (let idx = 0; idx < FALLBACK_MODELS.length; idx++) {
    const model = FALLBACK_MODELS[idx];
    try {
      const response = await axios.post(
        GROQ_API_URL,
        {
          model,
          messages: [{ role: "system", content: GROQ_SYSTEM_PROMPT }, ...messages],
          temperature: 0.6,
          max_tokens: 4096,
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 30000,
        }
      );

      const reply = cleanAiReply(response.data?.choices?.[0]?.message?.content);
      if (!reply) throw new Error(`Model ${model} mengembalikan respons kosong`);
      return reply;
    } catch (err) {
      lastError = err;
      const status = err.response?.status;
      if (idx < FALLBACK_MODELS.length - 1 && (status === 429 || status === 502 || status === 503)) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  throw lastError;
}

/**
 * Streaming SSE Groq dengan multi-model fallback.
 * Jika gagal sebelum token pertama keluar, otomatis pindah ke model cadangan!
 */
async function streamGroqWithRetry(messages, { onDelta, signal } = {}) {
  let lastError;

  for (let idx = 0; idx < FALLBACK_MODELS.length; idx++) {
    if (signal?.aborted) throw new Error("Request dibatalkan oleh klien");
    const model = FALLBACK_MODELS[idx];
    let emittedAny = false;

    try {
      const response = await axios.post(
        GROQ_API_URL,
        {
          model,
          messages: [{ role: "system", content: GROQ_SYSTEM_PROMPT }, ...messages],
          temperature: 0.6,
          max_tokens: 4096,
          stream: true,
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json",
          },
          responseType: "stream",
          timeout: 35000,
          signal,
        }
      );

      const filter = createThinkStreamFilter((cleanChunk) => {
        emittedAny = true;
        onDelta?.(cleanChunk);
      });

      await new Promise((resolve, reject) => {
        let lineBuf = "";
        const stream = response.data;

        const onAbort = () => {
          stream.destroy();
          resolve();
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });

        stream.on("data", (chunk) => {
          lineBuf += chunk.toString("utf8");
          const lines = lineBuf.split("\n");
          lineBuf = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") continue;
            try {
              const parsed = JSON.parse(payload);
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) filter.push(delta);
            } catch {
              // Abaikan baris parsial non-JSON
            }
          }
        });

        stream.on("end", () => {
          signal?.removeEventListener?.("abort", onAbort);
          resolve();
        });

        stream.on("error", (err) => {
          signal?.removeEventListener?.("abort", onAbort);
          reject(err);
        });
      });

      const finalReply = filter.getFullText();
      if (!finalReply && !signal?.aborted) {
        throw new Error(`Stream dari ${model} kosong`);
      }
      return finalReply;
    } catch (err) {
      lastError = err;
      // Jika sudah terlanjur mengirim sebagian teks ke klien atau dibatalkan, hentikan retry
      if (emittedAny || signal?.aborted) throw err;

      const status = err.response?.status;
      if (idx < FALLBACK_MODELS.length - 1 && (status === 429 || status === 502 || status === 503)) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  throw lastError;
}

module.exports = {
  GROQ_SYSTEM_PROMPT,
  FALLBACK_MODELS,
  sanitizeChatMessages,
  cleanAiReply,
  getFriendlyAiError,
  createThinkStreamFilter,
  callGroqWithRetry,
  streamGroqWithRetry,
};
