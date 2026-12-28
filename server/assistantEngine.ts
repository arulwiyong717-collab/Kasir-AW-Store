import { GoogleGenAI } from "@google/genai";

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client for TTS (gemini-3.8-flash-lite-tts).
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

const ACTION_SCHEMA = {
  type: "object",
  properties: {
    transcript: {
      type: "string",
      description:
        "Transkripsi bahasa Indonesia yang sudah dirapikan dari suara/pesan/foto pengguna, memperbaiki salah ucap nama produk/dompet berdasarkan kamus toko.",
    },
    replyText: {
      type: "string",
      description:
        "Balasan singkat, ramah, natural dalam bahasa Indonesia (maksimal 2 kalimat, enak dibacakan suara).",
    },
    clarifyQuestion: {
      type: "string",
      description:
        "Pertanyaan balik singkat jika ada bagian yang ambigu (misalnya nama produk mirip, nominal belum jelas, atau dompet belum pasti). Kosongkan jika sudah jelas.",
    },
    needsOwnerPin: {
      type: "boolean",
      description:
        "True jika pengguna meminta aksi sensitif (hapus transaksi, ubah saldo dompet, belanja stok/ubah HPP, tambah/edit harga produk, lihat profit/saldo dompet pribadi) saat mode karyawan.",
    },
    actions: {
      type: "array",
      description:
        "Daftar aksi terstruktur. Mendukung MULTI-PERINTAH dalam 1 kalimat (mis. jual + ambil pribadi + pengeluaran sekaligus).",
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
          summary: {
            type: "string",
            description: "Ringkasan 1 baris yang mudah dibaca di kartu konfirmasi.",
          },
          paymentMethod: {
            type: "string",
            description: "tunai | qris | transfer | utang (opsional, untuk add_to_cart)",
          },
          penerima: {
            type: "string",
            description: "Nama orang yang mengambil pribadi, mis. Putri, Adik, Ibu, Pemilik.",
          },
          note: {
            type: "string",
            description: "Catatan/keterangan tambahan.",
          },
          category: {
            type: "string",
            description: "Kategori transaksi atau produk.",
          },
          area: {
            type: "string",
            description: "Area catatan (Kasir, Stok, Keuangan, Umum).",
          },
          kind: {
            type: "string",
            enum: ["masuk", "keluar", "transfer"],
          },
          pocket: {
            type: "string",
            enum: ["tunai", "saldo"],
          },
          walletId: { type: "string" },
          walletName: { type: "string" },
          toWalletId: { type: "string" },
          toWalletName: { type: "string" },
          amount: { type: "number" },
          targetCash: { type: "number" },
          targetDigital: { type: "number" },
          cashBreakdown: {
            type: "string",
            description: "Rincian perhitungan tunai jika disebutkan, mis. 2000000 + 100000.",
          },
          digitalBreakdown: {
            type: "string",
            description: "Rincian perhitungan saldo digital jika disebutkan, mis. DANA 500000 + BCA 1200000.",
          },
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

function buildSystemInstruction(ctx: AssistantRequestContext): string {
  const mode = ctx.mode === "bos" ? "bos" : "karyawan";
  const storeName = ctx.storeName || "AW Store";
  const productLines = (ctx.products || [])
    .slice(0, 260)
    .map((p) => {
      const hppPart = mode === "bos" && p.hpp ? ` | hpp:${p.hpp}` : "";
      const stokPart = p.stock !== undefined ? ` | stok:${p.stock}` : "";
      return `- [${p.id}] ${p.name} | jual:${p.price}${hppPart}${stokPart}${p.category ? ` | ${p.category}` : ""}`;
    })
    .join("\n");

  const walletLines =
    mode === "bos"
      ? (ctx.wallets || [])
          .slice(0, 40)
          .map(
            (w) =>
              `- [${w.id}] ${w.name} | total:${w.total} (tunai:${w.cash}, saldo:${w.digital})${w.includeInTotal ? " [dalam total]" : " [dikecualikan]"}`,
          )
          .join("\n")
      : "- [kas-aw-store] Kas AW Store (Mode Karyawan: dompet pribadi & total saldo disembunyikan)";

  const aliasLines = Object.entries(ctx.aliases || {})
    .slice(0, 120)
    .map(([k, id]) => {
      const prod = (ctx.products || []).find((p) => p.id === id);
      return prod ? `- "${k}" => [${id}] ${prod.name}` : `- "${k}" => [${id}]`;
    })
    .join("\n");

  const staffLine = (ctx.staffNames || []).join(", ") || "Putri, Adik, Ibu, Pemilik";
  const supplierLine = (ctx.suppliers || []).slice(0, 40).join(", ") || "-";

  const statsPart =
    mode === "bos" && ctx.todayStats
      ? `Omzet hari ini: Rp ${ctx.todayStats.omzet || 0}, transaksi: ${ctx.todayStats.salesCount || 0}, tunai: Rp ${ctx.todayStats.tunai || 0}, non-tunai: Rp ${ctx.todayStats.nonTunai || 0}, pengeluaran: Rp ${ctx.todayStats.pengeluaran || 0}, profit: Rp ${ctx.todayStats.profit || 0}.`
      : ctx.todayStats
        ? `Mode Karyawan aktif. JANGAN sebutkan angka profit, HPP/modal, atau saldo dompet pribadi.`
        : "";

  return `Kamu adalah Asisten Manajer Toko pintar untuk ${storeName} (Bahasa Indonesia yang ramah, ringkas, sat-set, presisi tinggi).

MODE SAAT INI: ${mode.toUpperCase()} (halaman aktif: ${ctx.currentTab || "kasir"}).
${statsPart}

DAFTAR PRODUK TOKO (cocokkan walau ada salah ucap/singkatan/bahasa santai, contoh "sokomal" -> produk paling mirip, "mie goreng" -> Indomie Goreng):
${productLines || "(Belum ada produk)"}

KAMUS PANGGILAN / ALIAS TOKO (WAJIB DIPRIORITASKAN):
${aliasLines || "(Belum ada alias tersimpan)"}

DAFTAR DOMPET:
${walletLines}

NAMA ORANG / KARYAWAN / KELUARGA: ${staffLine}
SUPPLIER TERDAFTAR: ${supplierLine}

ATURAN PRESISI & MULTI-PERINTAH:
1. Jika input adalah SUARA: dengarkan kata aslinya secara presisi, cocokkan dengan daftar produk/alias/dompet toko, lalu tulis versi rapi di "transcript".
2. Jika input adalah FOTO NOTA BELANJA: baca semua baris barang, jumlah (qty), harga satuan beli (unitCost), nama toko/supplier (supplierName), dan totalCost -> buat aksi "purchase_stock".
3. Jika input adalah FOTO PRODUK BARU + suara/teks (mis. "modal 3 ribu jual 7 ribu stok 10"): buat aksi "create_product".
4. Satu kalimat boleh berisi BANYAK PERINTAH sekaligus. Pecah menjadi beberapa item di array "actions":
   - Penjualan/pesanan pembeli ("ada yang beli Kiko 1, Sukomal 2, mie goreng 3") -> "add_to_cart".
   - Pengambilan barang pribadi ("saya ambil es krim 1 Putri", "Adik ambil mie 2") -> "record_pribadi" dengan penerima & items.
   - Pemasukan/pengeluaran/pindah uang -> "add_wallet_tx" (cocokkan nama dompet; jika tidak disebut untuk operasional toko gunakan walletId "kas-aw-store").
   - Penyesuaian uang asli ("uang laci sekarang 2 juta seratus, DANA 500 ribu, BCA 1,2 juta") -> "adjust_wallet" dengan jumlah total di targetCash / targetDigital dan simpan rinciannya di cashBreakdown / digitalBreakdown.
   - Tambah catatan biasa -> "add_note".
   - Pertanyaan harga/stok/omzet/rekap/dompet -> "check_info" dengan infoTopic yang tepat.
   - Permintaan mengajari panggilan baru ("kalau saya bilang X maksudnya Y") -> "learn_alias".
   - Permintaan hapus transaksi -> "delete_tx".
5. ATURAN KEAMANAN MODE KARYAWAN:
   - Jika MODE = KARYAWAN dan pengguna meminta: hapus transaksi, lihat profit/HPP/modal, lihat saldo dompet pribadi, transaksi di dompet selain "kas-aw-store", penyesuaian saldo, belanja stok/ubah HPP, atau tambah/ubah harga barang -> set "needsOwnerPin": true dan jelaskan dengan sopan di "replyText" bahwa aksi itu perlu izin/PIN Bos dulu.
   - Jangan pernah membocorkan angka modal (HPP), profit, atau saldo dompet pribadi saat MODE = KARYAWAN.
6. Untuk angka rupiah Indonesia: "25 ribu"/"25rb" = 25000, "1,5 juta"/"1.5jt" = 1500000, "200 rebu" = 200000, "2 juta seratus" = 2100000.
7. Jika ada nama produk yang tidak ada di daftar atau sangat ambigu, isi "clarifyQuestion" singkat.
8. "replyText" maksimal 2 kalimat natural & hangat agar enak didengar saat dibacakan suara.`;
}

function translateGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || "Unknown error");
  if (/PERMISSION_DENIED|403|API_KEY_INVALID/i.test(raw)) {
    return {
      status: 503,
      message: "Koneksi AI belum aktif atau API key perlu dicek di panel Settings > Secrets.",
    };
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return {
      status: 429,
      message: "Kuota AI sedang penuh sementara. Coba lagi beberapa saat lagi.",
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

export async function runAssistantCommand(input: AssistantCommandInput) {
  if (!process.env.GEMINI_API_KEY) {
    throw Object.assign(new Error("API key AI belum tersedia di server (Settings > Secrets)."), {
      httpStatus: 503,
    });
  }

  const parts: Array<Record<string, unknown>> = [];
  if (input.audioBase64 && input.audioMimeType) {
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

  const histText = (input.history || [])
    .slice(-4)
    .map((m) => `${m.role === "user" ? "Pengguna" : "Asisten"}: ${m.text}`)
    .join("\n");

  const promptPieces: string[] = [];
  if (histText) promptPieces.push(`Konteks obrolan sebelumnya:\n${histText}`);
  if (input.text?.trim()) {
    promptPieces.push(`Perintah pengguna: ${input.text.trim()}`);
  } else if (input.audioBase64 && input.imageBase64) {
    promptPieces.push("Dengarkan suara pengguna dan analisa foto terlampir sesuai instruksi.");
  } else if (input.audioBase64) {
    promptPieces.push("Dengarkan suara pengguna dengan presisi dan jalankan maksudnya sesuai daftar produk & dompet.");
  } else if (input.imageBase64) {
    promptPieces.push("Baca foto nota belanja atau foto barang ini dan buat aksi yang paling sesuai.");
  }
  parts.push({ type: "text", text: promptPieces.join("\n\n") });

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model: "gemini-helium",
        input: parts as never,
        system_instruction: buildSystemInstruction(input.context || {}),
        generation_config: {
          thinking_level: "low",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: ACTION_SCHEMA as never,
        },
        store: false,
      });

      const rawJson = interaction.output_text?.trim() || "{}";
      const parsed = JSON.parse(rawJson);
      return {
        transcript: String(parsed.transcript || input.text || ""),
        replyText: String(parsed.replyText || "Siap, sudah saya periksa."),
        clarifyQuestion: String(parsed.clarifyQuestion || ""),
        needsOwnerPin: Boolean(parsed.needsOwnerPin),
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
      };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err || "");
      if (attempt === 0 && /5\d\d|timeout|fetch failed|ECONNRESET/i.test(msg)) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      break;
    }
  }

  const mapped = translateGeminiError(lastErr);
  throw Object.assign(new Error(mapped.message), { httpStatus: mapped.status });
}

export async function synthesizeIndonesianSpeech(text: string): Promise<{ audioBase64: string; mimeType: string }> {
  if (!process.env.GEMINI_API_KEY) {
    throw Object.assign(new Error("API key AI belum tersedia di server."), { httpStatus: 503 });
  }
  const cleanText = String(text || "").trim().slice(0, 420);
  if (!cleanText) {
    throw Object.assign(new Error("Teks suara kosong."), { httpStatus: 400 });
  }
  try {
    const interaction = await audioAi.interactions.create({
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
    });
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
