import { GoogleGenAI } from "@google/genai";
import { extractJsonObject } from "../src/utils/assistantLogic.ts";

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client for TTS (gemini-3.8-flash-lite-tts) and STT (gemini-3.5-transcribe).
export const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

export interface AssistantRequestContext {
  storeName?: string;
  mode?: "bos" | "karyawan";
  currentTab?: string;
  products?: Array<{
    id: string;
    name: string;
    price: number;
    hpp?: number;
    stock?: number;
    category?: string;
  }>;
  wallets?: Array<{
    id: string;
    name: string;
    cash: number;
    digital: number;
    total: number;
    includeInTotal?: boolean;
  }>;
  aliases?: Record<string, string>;
  staffNames?: string[];
  suppliers?: string[];
  todayStats?: {
    salesCount?: number;
    omzet?: number;
    tunai?: number;
    nonTunai?: number;
    pengeluaran?: number;
    profit?: number;
  };
  recentPribadi?: Array<{ penerima: string; items: string }>;
}

export interface AssistantCommandInput {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  imageBase64?: string;
  imageMimeType?: string;
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  context: AssistantRequestContext;
}

export interface AssistantCommandResult {
  transcript: string;
  replyText: string;
  clarifyQuestion: string;
  needsOwnerPin: boolean;
  actions: unknown[];
  provider: string;
  latencyMs: number;
}

const ACTION_SCHEMA = {
  type: "object",
  properties: {
    transcript: { type: "string" },
    replyText: { type: "string" },
    clarifyQuestion: { type: "string" },
    needsOwnerPin: { type: "boolean" },
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "add_to_cart",
              "record_pribadi",
              "add_wallet_tx",
              "adjust_wallet",
              "purchase_stock",
              "create_product",
              "update_product_price",
              "add_note",
              "check_info",
              "delete_tx",
              "learn_alias",
            ],
          },
          summary: { type: "string" },
          paymentMethod: { type: "string" },
          penerima: { type: "string" },
          note: { type: "string" },
          category: { type: "string" },
          area: { type: "string" },
          kind: { type: "string", enum: ["masuk", "keluar", "transfer"] },
          pocket: { type: "string", enum: ["tunai", "saldo"] },
          walletId: { type: "string" },
          walletName: { type: "string" },
          toWalletId: { type: "string" },
          toWalletName: { type: "string" },
          amount: { type: "number" },
          targetCash: { type: "number" },
          targetDigital: { type: "number" },
          cashBreakdown: { type: "string" },
          digitalBreakdown: { type: "string" },
          supplierName: { type: "string" },
          totalCost: { type: "number" },
          productId: { type: "string" },
          productName: { type: "string" },
          spokenAlias: { type: "string" },
          price: { type: "number" },
          hpp: { type: "number" },
          stock: { type: "number" },
          infoTopic: {
            type: "string",
            enum: [
              "price",
              "stock",
              "sales_today",
              "profit",
              "wallets",
              "low_stock",
              "pribadi_today",
              "daily_recap",
            ],
          },
          productQuery: { type: "string" },
          targetDescription: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                productId: { type: "string" },
                spokenName: { type: "string" },
                productName: { type: "string" },
                qty: { type: "number" },
                unitCost: { type: "number" },
                suggestedPrice: { type: "number" },
              },
              required: ["spokenName", "qty"],
            },
          },
        },
        required: ["type", "summary"],
      },
    },
  },
  required: ["transcript", "replyText", "actions"],
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout (${Math.round(ms / 1000)}d): ${label}`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function buildSystemInstruction(ctx: AssistantRequestContext): string {
  const mode = ctx.mode === "bos" ? "bos" : "karyawan";
  const storeName = ctx.storeName || "AW Store";
  // Keep prompt compact for sub-2s latency
  const productLines = (ctx.products || [])
    .slice(0, 180)
    .map((p) => {
      const hppPart = mode === "bos" && p.hpp ? `|h:${p.hpp}` : "";
      const stokPart = p.stock !== undefined ? `|s:${p.stock}` : "";
      return `${p.id}|${p.name}|${p.price}${hppPart}${stokPart}`;
    })
    .join("\n");

  const walletLines =
    mode === "bos"
      ? (ctx.wallets || [])
          .slice(0, 30)
          .map((w) => `${w.id}|${w.name}|t:${w.cash}|d:${w.digital}`)
          .join("\n")
      : "kas-aw-store|Kas AW Store";

  const aliasLines = Object.entries(ctx.aliases || {})
    .slice(0, 100)
    .map(([k, id]) => `${k}=>${id}`)
    .join(", ");

  const staffLine = (ctx.staffNames || []).join(", ") || "Putri, Adik, Ibu, Pemilik";

  const statsPart =
    mode === "bos" && ctx.todayStats
      ? `Stats: omzet=${ctx.todayStats.omzet || 0}, trx=${ctx.todayStats.salesCount || 0}, tunai=${ctx.todayStats.tunai || 0}, nonTunai=${ctx.todayStats.nonTunai || 0}, keluar=${ctx.todayStats.pengeluaran || 0}, profit=${ctx.todayStats.profit || 0}`
      : "Mode KARYAWAN: sembunyikan HPP, profit, dan dompet pribadi.";

  return `Asisten Kasir ${storeName} (Bahasa Indonesia ramah, singkat, cepat, presisi).
MODE: ${mode.toUpperCase()} | Tab: ${ctx.currentTab || "kasir"} | ${statsPart}
PRODUK (id|nama|jual|h:hpp|s:stok):
${productLines || "(kosong)"}
ALIAS: ${aliasLines || "-"}
DOMPET (id|nama|t:tunai|d:digital):
${walletLines}
ORANG: ${staffLine}

TUGAS: Balas HANYA JSON valid dengan field: transcript, replyText (maks 2 kalimat natural), clarifyQuestion, needsOwnerPin (bool), actions[].
Tipe action yang tersedia:
- add_to_cart: pesanan pembeli ("beli Kiko 1, mie 2") -> items[{productId,spokenName,productName,qty}]
- record_pribadi: ambil pribadi ("Putri ambil es krim 1") -> penerima, items[...]
- add_wallet_tx: masuk/keluar/transfer uang -> kind, pocket(tunai/saldo), walletId, walletName, toWalletId, amount, category, note (default operasional: kas-aw-store)
- adjust_wallet: sesuaikan saldo nyata -> walletId, walletName, targetCash, targetDigital, cashBreakdown, digitalBreakdown
- purchase_stock: nota/belanja stok -> supplierName, totalCost, items[{productId,spokenName,productName,qty,unitCost}]
- create_product: produk baru -> productName, price, hpp, stock, category
- update_product_price: ubah harga -> productId, productName, price, hpp
- add_note: catatan biasa -> area, note
- check_info: tanya harga/stok/omzet/rekap/dompet -> infoTopic(price|stock|sales_today|profit|wallets|low_stock|pribadi_today|daily_recap), productQuery
- delete_tx: hapus transaksi -> targetDescription
- learn_alias: "kalau saya bilang X maksudnya Y" -> spokenAlias, productId, productName

ATURAN:
- 1 kalimat boleh berisi BANYAK action.
- Rupiah santai: "25rb"=25000, "1,5jt"=1500000, "2 juta seratus"=2100000.
- Cocokkan salah ucap/typo suara ke PRODUK/ALIAS terdekat ("sokomal" -> produk paling mirip).
- Jika MODE=KARYAWAN dan user minta delete_tx / adjust_wallet / purchase_stock / create_product / update_product_price / profit / wallets / dompet selain kas-aw-store -> set needsOwnerPin:true.`;
}

function normalizeParsedResult(
  parsed: Record<string, unknown>,
  fallbackText: string,
  provider: string,
  startedAt: number,
): AssistantCommandResult {
  return {
    transcript: String(parsed.transcript || fallbackText || ""),
    replyText: String(parsed.replyText || "Siap, sudah saya proses."),
    clarifyQuestion: String(parsed.clarifyQuestion || ""),
    needsOwnerPin: Boolean(parsed.needsOwnerPin),
    actions: Array.isArray(parsed.actions) ? parsed.actions : [],
    provider,
    latencyMs: Date.now() - startedAt,
  };
}

// Fast dedicated Indonesian STT using gemini-3.5-transcribe (v1beta)
async function transcribeAudioFast(audioBase64: string, audioMimeType: string, ctx: AssistantRequestContext): Promise<string> {
  const sampleNames = (ctx.products || []).slice(0, 40).map((p) => p.name).join(", ");
  const interaction = await withTimeout(
    audioAi.interactions.create({
      model: "gemini-3.5-transcribe",
      input: [
        {
          type: "audio",
          mime_type: audioMimeType,
          data: audioBase64,
        },
        {
          type: "text",
          text: `Transkripsikan rekaman suara kasir toko Bahasa Indonesia ini dengan presisi (hanya tulis kalimat yang benar-benar diucapkan, jangan mengarang). Contoh istilah toko: ${sampleNames || "AW Store"}.`,
        },
      ],
      store: false,
    }),
    9000,
    "transkripsi suara",
  );
  return (interaction.output_text || "").trim();
}

// Optional server-side OpenAI-compatible backup provider (from .env only)
async function runEnvFallbackProvider(
  promptText: string,
  sysPrompt: string,
  imageBase64?: string,
  imageMimeType?: string,
): Promise<{ parsed: Record<string, unknown>; provider: string } | null> {
  const candidates: Array<{ name: string; url: string; key: string; model: string }> = [];
  if (process.env.CUSTOM_AI_BASE_URL && process.env.CUSTOM_AI_API_KEY) {
    const base = process.env.CUSTOM_AI_BASE_URL.replace(/\/+$/, "");
    candidates.push({
      name: "Router Server",
      url: base.endsWith("/chat/completions") ? base : `${base}/chat/completions`,
      key: process.env.CUSTOM_AI_API_KEY,
      model: process.env.CUSTOM_AI_MODEL || "auto",
    });
  }
  if (process.env.OPENROUTER_API_KEY) {
    candidates.push({
      name: "OpenRouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: process.env.OPENROUTER_API_KEY,
      model: process.env.OPENROUTER_MODEL || "openrouter/free",
    });
  }
  if (process.env.GROQ_API_KEY && !imageBase64) {
    candidates.push({
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
    });
  }

  for (const c of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 11000);
    try {
      const userContent: unknown = imageBase64
        ? [
            { type: "text", text: promptText },
            { type: "image_url", image_url: { url: `data:${imageMimeType || "image/jpeg"};base64,${imageBase64}` } },
          ]
        : promptText;
      const resp = await fetch(c.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${c.key}`,
        },
        body: JSON.stringify({
          model: c.model,
          messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: userContent },
          ],
          response_format: { type: "json_object" },
          temperature: 0.1,
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = data?.choices?.[0]?.message?.content || "";
      const parsed = extractJsonObject(raw);
      if (parsed && (parsed.replyText || Array.isArray(parsed.actions))) {
        return { parsed, provider: c.name };
      }
    } catch {
      // Try next configured fallback
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function translateGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || "Unknown error");
  if (/Timeout/i.test(raw)) {
    return {
      status: 504,
      message: "Koneksi AI terlalu lama (>12 detik). Coba ulangi atau tambahkan provider cadangan di tab Router.",
    };
  }
  if (/PERMISSION_DENIED|403|API_KEY_INVALID/i.test(raw)) {
    return {
      status: 503,
      message: "Koneksi AI belum aktif atau API key perlu dicek di panel Settings > Secrets.",
    };
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return {
      status: 429,
      message: "Kuota AI sedang penuh sementara. Sistem otomatis bisa berpindah ke provider cadangan di tab Router.",
    };
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return {
      status: 502,
      message: "Layanan model AI sementara tidak ditemukan. Coba ulangi sebentar lagi.",
    };
  }
  return {
    status: 502,
    message: "Asisten AI gagal memproses permintaan saat ini. Coba ulangi sebentar lagi.",
  };
}

export async function runAssistantCommand(input: AssistantCommandInput): Promise<AssistantCommandResult> {
  const startedAt = Date.now();
  const sysPrompt = buildSystemInstruction(input.context || {});

  let textFromVoice = "";
  let useRawAudioFallback = false;

  // Step 1: Transcribe audio accurately & quickly with gemini-3.5-transcribe
  if (input.audioBase64 && input.audioMimeType && process.env.GEMINI_API_KEY) {
    try {
      textFromVoice = await transcribeAudioFast(input.audioBase64, input.audioMimeType, input.context || {});
    } catch {
      useRawAudioFallback = true;
    }
  } else if (input.audioBase64 && input.audioMimeType) {
    useRawAudioFallback = true;
  }

  const combinedText = [textFromVoice, input.text?.trim() || ""].filter(Boolean).join(" ").trim();
  if (input.audioBase64 && !useRawAudioFallback && !combinedText && !input.imageBase64) {
    return {
      transcript: "",
      replyText: "Suaranya belum terdengar jelas. Coba tekan mic dan bicara lebih dekat ya.",
      clarifyQuestion: "",
      needsOwnerPin: false,
      actions: [],
      provider: "Gemini Transcribe",
      latencyMs: Date.now() - startedAt,
    };
  }

  const histText = (input.history || [])
    .slice(-4)
    .map((m) => `${m.role === "user" ? "U" : "A"}: ${m.text}`)
    .join("\n");

  const promptPieces: string[] = [];
  if (histText) promptPieces.push(`Konteks:\n${histText}`);
  if (combinedText) {
    promptPieces.push(`Perintah: ${combinedText}`);
  } else if (input.audioBase64 && input.imageBase64) {
    promptPieces.push("Dengarkan suara dan analisa foto terlampir.");
  } else if (input.audioBase64) {
    promptPieces.push("Dengarkan suara dan ekstrak aksi kasir.");
  } else if (input.imageBase64) {
    promptPieces.push("Baca foto nota belanja atau produk ini.");
  }
  const promptText = promptPieces.join("\n\n");

  let lastErr: unknown;

  // Step 2: Primary ultra-fast model — gemini-3.5-flash-lite (~1.2s!)
  if (process.env.GEMINI_API_KEY) {
    const parts: Array<Record<string, unknown>> = [];
    if (useRawAudioFallback && input.audioBase64 && input.audioMimeType) {
      parts.push({
        type: "audio",
        mime_type: input.audioMimeType,
        data: input.audioBase64,
      });
    }
    if (input.imageBase64 && input.imageMimeType) {
      parts.push({
        type: "image",
        mime_type: input.imageMimeType,
        data: input.imageBase64,
      });
    }
    parts.push({ type: "text", text: promptText });

    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model: "gemini-3.5-flash-lite",
          input: parts as never,
          system_instruction: sysPrompt,
          generation_config: {
            thinking_level: "minimal",
          },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: ACTION_SCHEMA as never,
          },
          store: false,
        }),
        input.imageBase64 || useRawAudioFallback ? 15000 : 10000,
        "Gemini Flash Lite",
      );

      const parsed = extractJsonObject(interaction.output_text || "{}");
      return normalizeParsedResult(parsed, combinedText, "Gemini Flash Lite", startedAt);
    } catch (err) {
      lastErr = err;
    }
  } else {
    lastErr = new Error("API key AI belum tersedia di server (Settings > Secrets).");
  }

  // Step 3: Automatic server-side failover to env-configured router (9Router / OpenRouter / Groq)
  const fallback = await runEnvFallbackProvider(
    promptText,
    sysPrompt,
    input.imageBase64,
    input.imageMimeType,
  );
  if (fallback) {
    return normalizeParsedResult(fallback.parsed, combinedText, fallback.provider, startedAt);
  }

  const mapped = translateGeminiError(lastErr);
  throw Object.assign(new Error(mapped.message), { httpStatus: mapped.status });
}

export async function synthesizeIndonesianSpeech(text: string): Promise<{ audioBase64: string; mimeType: string }> {
  if (!process.env.GEMINI_API_KEY) {
    throw Object.assign(new Error("API key AI belum tersedia di server."), { httpStatus: 503 });
  }
  const cleanText = String(text || "").trim().slice(0, 320);
  if (!cleanText) {
    throw Object.assign(new Error("Teks suara kosong."), { httpStatus: 400 });
  }
  try {
    const interaction = await withTimeout(
      audioAi.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: cleanText,
            annotations: [
              {
                type: "speech_metadata",
                style: "Friendly, warm, clear Indonesian store assistant voice",
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              language: "id-ID",
              voice: "Kore",
            },
          ],
        } as never,
        store: false,
      }),
      8000,
      "TTS suara",
    );
    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error("Audio tidak tersedia.");
    }
    return {
      audioBase64: audio.data,
      mimeType: audio.mime_type || "audio/wav",
    };
  } catch (err) {
    const mapped = translateGeminiError(err);
    throw Object.assign(new Error(mapped.message), { httpStatus: mapped.status });
  }
}
