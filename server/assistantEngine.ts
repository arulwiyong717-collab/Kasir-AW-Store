import { GoogleGenAI } from "@google/genai";
import { extractJsonObject } from "../src/utils/assistantLogic.ts";

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
    retryOptions: {
      attempts: 1,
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
    retryOptions: {
      attempts: 1,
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

export interface AssistantImageInput {
  base64: string;
  mimeType: string;
}

export interface AssistantCommandInput {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  imageBase64?: string;
  imageMimeType?: string;
  images?: AssistantImageInput[];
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
              "record_piutang",
              "pay_piutang",
              "adjust_stock",
            ],
          },
          summary: { type: "string" },
          paymentMethod: { type: "string" },
          penerima: { type: "string" },
          customerName: { type: "string" },
          note: { type: "string" },
          category: { type: "string" },
          area: { type: "string" },
          kind: { type: "string", enum: ["masuk", "keluar", "transfer"] },
          pocket: { type: "string", enum: ["tunai", "saldo"] },
          toPocket: { type: "string", enum: ["tunai", "saldo"] },
          walletId: { type: "string" },
          walletName: { type: "string" },
          toWalletId: { type: "string" },
          toWalletName: { type: "string" },
          amount: { type: "number" },
          targetCash: { type: "number" },
          isLoss: { type: "boolean" },
          targetDigital: { type: "number" },
          cashBreakdown: { type: "string" },
          digitalBreakdown: { type: "string" },
          supplierName: { type: "string" },
          sumber: { type: "string", enum: ["laci", "saldo", "modal", "cadangan"] },
          totalCost: { type: "number" },
          productId: { type: "string" },
          productName: { type: "string" },
          spokenAlias: { type: "string" },
          price: { type: "number" },
          hpp: { type: "number" },
          stock: { type: "number" },
          targetStock: { type: "number" },
          stockDelta: { type: "number" },
          infoTopic: {
            type: "string",
            enum: [
              "price",
              "hpp",
              "stock",
              "sales_today",
              "profit",
              "wallets",
              "low_stock",
              "pribadi_today",
              "daily_recap",
              "purchases",
              "expenses",
              "transactions",
              "piutang",
              "utang",
              "notes",
            ],
          },
          dateRange: {
            type: "string",
            enum: ["today", "yesterday", "week", "month"],
          },
          dateStart: { type: "string" },
          dateEnd: { type: "string" },
          supplierQuery: { type: "string" },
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
                shopName: { type: "string" },
                qty: { type: "number" },
                spokenPrice: { type: "number" },
                isiPcs: { type: "number" },
                unitCost: { type: "number" },
                lineSubtotal: { type: "number" },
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
    .slice(0, 350)
    .map((p) => {
      const hppPart = mode === "bos" && p.hpp ? `|h:${p.hpp}` : "";
      const stokPart = p.stock !== undefined ? `|s:${p.stock}` : "";
      const catPart = p.category ? `|c:${p.category}` : "";
      return `${p.id}|${p.name}|${p.price}${hppPart}${stokPart}${catPart}`;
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
- add_wallet_tx: masuk/keluar/transfer uang -> kind, pocket(tunai/saldo), toPocket(tunai/saldo jika transfer antar kantong), walletId, walletName, toWalletId, toWalletName, amount, category, note (default operasional: kas-aw-store)
- adjust_wallet: sesuaikan saldo nyata -> walletId, walletName, targetCash, targetDigital, cashBreakdown, digitalBreakdown
- purchase_stock: nota/screenshot Shopee atau belanja stok -> supplierName (mis. "Shopee" atau nama toko), sumber ("saldo" jika bayar lewat Shopee/ShopeePay/transfer/QRIS/DANA/OVO/bank, "modal" jika dari Kotak Modal Kulakan, "cadangan" jika Dana Cadangan, atau "laci" jika cash laci), totalCost (TOTAL PESANAN / "Total X produk" yang dibayar termasuk ongkir/biaya layanan), items[{productId,spokenName,productName,shopName,qty,isiPcs,unitCost,lineSubtotal,suggestedPrice}]. shopName = nama toko spesifik per barang jika terlihat di screenshot Shopee (mis. "Shopee - Toys Center Group 01", "Shopee - Stationix.1524"). isiPcs = isi dalam 1 pack bila tertulis di judul (contoh "20pcs gantungan kunci" -> qty:1, isiPcs:20; "12pcs kalung" -> qty:1, isiPcs:12; satuan biasa -> isiPcs:1). lineSubtotal = total harga baris sebelum ongkir.
- create_product: 1 produk baru tunggal (bukan dari nota multi-item) -> productName, price, hpp, stock, category
- update_product_price: ubah harga -> productId, productName, price, hpp
- adjust_stock: koreksi stok opname / barang rusak/hilang TANPA uang kas ("stok Aqua ternyata 12", "susu basi/rusak 2 pcs", "tambah stok pulpen 3 selisih hitung") -> productId, productName, targetStock (jika disebut angka akhir "jadi 12"), stockDelta (jika +/- selisih, mis. -2 rusak atau +3 selisih), note (alasan)
- record_piutang: catat kasbon/piutang pelanggan baru ("Bu Siti kasbon 50rb", "Pak Budi ngutang Kiko 2") -> customerName, amount (boleh 0 bila ada items), items (opsional jika barang disebut), note
- pay_piutang: catat bayar/cicil/lunas kasbon pelanggan ("Bu Siti bayar kasbon 20rb tunai", "Pak Budi lunasin utang transfer") -> customerName, amount (0 jika lunas semua), paymentMethod ("tunai"|"transfer")
- add_note: catatan biasa -> area, note
- check_info: tanya info toko! PILIH infoTopic yang PALING TEPAT (JANGAN lempar semua ke daily_recap!):
  • "purchases": pembelian barang / belanja stok / kulakan / "ada belanja hari ini?" / "belanja di mana saja tokonya?" / "belanja di Shopee berapa?" -> opsional supplierQuery (mis. "Shopee"), dateRange(today|yesterday|week|month), dateStart/dateEnd(YYYY-MM-DD).
  • "expenses": pengeluaran / uang keluar / biaya operasional (listrik, bensin, makan, dll) -> opsional dateRange, supplierQuery/targetDescription.
  • "transactions": daftar transaksi penjualan / "tadi apa saja yang laku?" / "barang terlaris" -> opsional dateRange.
  • "sales_today": ringkasan omzet penjualan -> opsional dateRange.
  • "profit": estimasi laba kotor -> opsional dateRange.
  • "wallets": saldo dompet (isi walletId+walletName jika tanya SATU dompet seperti "BM" -> "Tf Bi Em 15jt"; kosongkan jika semua dompet).
  • "low_stock": barang yang stoknya habis/menipis.
  • "pribadi_today": pengambilan pribadi / dipakai keluarga -> opsional dateRange.
  • "piutang": kasbon / piutang pelanggan yang belum lunas -> opsional targetDescription (nama pelanggan).
  • "utang": utang usaha, cicilan, atau utang konsinyasi/titipan ke supplier.
  • "notes": catatan toko / pengingat / PR yang belum selesai.
  • "price" | "hpp" | "stock": cek harga/modal/stok produk -> productId, productName, productQuery (NAMA produk, JANGAN ID acak!).
  • "daily_recap": HANYA jika user minta rekap/laporan keseluruhan toko.
- delete_tx: hapus transaksi -> targetDescription
- learn_alias: "kalau saya bilang X maksudnya Y" -> spokenAlias, productId, productName

ATURAN:
- 1 kalimat boleh berisi BANYAK action.
- Rupiah santai: "25rb"=25000, "1,5jt"=1500000, "2 juta seratus"=2100000.
- NOTA/SCREENSHOT SHOPEE: JANGAN buat banyak kartu create_product kosong! Masukkan SEMUA barang ke 1 kartu purchase_stock per pesanan (atau 1 kartu gabungan) — aplikasi otomatis menandai mana yang "Produk Baru" vs "Stok +" dan menghitung HPP/pcs secara proporsional dari totalCost. Untuk belanja online/Shopee/transfer, isi sumber:"saldo" agar memotong Saldo Digital, bukan Laci Tunai! Rapikan nama produk (singkat & jelas, mis. "Cod Pensil Warna Rainbow..." -> "Pensil Warna Rainbow"). Isi shopName di setiap item bila nama toko Shopee terlihat. Jika 1 barang sama beda warna (mis. Pulpen Suntikan BIRU x2, MERAH x1, KUNING x1, HIJAU x1), gabungkan jadi 1 baris (qty:5, isiPcs:1, lineSubtotal:11763) agar tabel rapi! Set suggestedPrice:0 agar user isi harga jual per pcs sendiri. Abaikan barang di pinggir bawah yang harganya terpotong/tertutup.
- INGATAN DRAFT: Jika user meminta revisi, ganti nama, ubah qty/isi pcs, atau ubah total dari foto/draft sebelumnya yang sudah ada di [Draft: ...] pada Konteks, JANGAN minta kirim ulang foto! Langsung keluarkan draft purchase_stock / create_product yang sudah diperbarui.
- Selalu pahami kata rujukan ("itu", "tadi", "yang tadi", "barang itu", "bener ngga", "berapa harganya", "modalnya berapa") dari pesan atau [Draft: ...] terakhir di Konteks.
- Untuk action yang masih berupa draft (record_pribadi, add_wallet_tx, adjust_wallet, purchase_stock, create_product, update_product_price, adjust_stock, record_piutang, pay_piutang, add_note), JANGAN bilang "sudah dicatat/tersimpan" — bilang "Siap, ini draft tabelnya — bisa diedit langsung lalu klik Simpan."
- Untuk adjust_stock: set isLoss:true jika alasannya barang rusak, pecah, bocor, busuk, kedaluwarsa, hilang, atau susut (agar masuk Beban Susut / Kerugian HPP di Laporan Laba Rugi). Set isLoss:false jika sekadar koreksi hitungan/opname biasa.
- Foto nota belanja barang (banyak item) -> purchase_stock. Foto cek, bilyet giro, bukti transfer, atau nota pengeluaran -> baca nominal, tanggal, dan penerima lalu buat draft add_wallet_tx (kind:"keluar" jika pengeluaran, pocket:"saldo" untuk cek/giro/transfer atau "tunai" untuk struk cash). Jika nominal kurang terbaca, tetap buat replyText sopan yang menyebut hasil bacaan sementara dan tanya konfirmasi.
- ANTI SALAH BARANG & HARGA (WAJIB!):
  • JANGAN memaksa memilih productId produk lain jika merek/varian beda atau harga tidak cocok! Contoh: user bilang "teh pucuk" tapi di data hanya ada "Teh Gelas" (Rp 1.000) -> KOSONGKAN productId: "", simpan spokenName: "teh pucuk", dan tanya lewat clarifyQuestion.
  • Jika user menyebut nama umum ("permen karet", "air mineral", "es krim", "teh", "mie", "odol", "sampo") dan di data nama resminya adalah merek ("Big Babol", "Aqua", dll.) atau ada beberapa varian beda harga -> KOSONGKAN productId: "", tulis spokenName sesuai ucapan user, dan minta konfirmasi lewat clarifyQuestion agar aplikasi menampilkan pilihan harga & stok.
  • Jika user menyebut harga barang ("teh 4rb", "ambil es krim seribu", "permen 2000") -> isi spokenPrice (angka Rupiah, contoh 4000). JANGAN pernah memasukkan nominal harga ke field qty!
  • Khusus record_pribadi / add_to_cart: pertahankan spokenName asli persis ucapan user/keluarga agar sistem bisa memverifikasi kecocokan nama, alias, dan harga dengan ketat.
- Salah ketik ringan suara ke 1 produk yang JELAS sama ("sokomal" -> "Sukomal Cokelat") boleh diisi productId.
- Jika MODE=KARYAWAN dan user minta delete_tx / adjust_wallet / purchase_stock / create_product / update_product_price / adjust_stock / hpp / profit / purchases / expenses / utang / wallets / dompet selain kas-aw-store -> set needsOwnerPin:true.`;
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
    }, { retries: { strategy: "none" }, timeout_ms: 9000 }),
    9500,
    "transkripsi suara",
  );
  return (interaction.output_text || "").trim();
}

// Optional server-side OpenAI-compatible backup provider (from .env only)
async function runEnvFallbackProvider(
  promptText: string,
  sysPrompt: string,
  images: AssistantImageInput[] = [],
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
  if (process.env.GROQ_API_KEY && images.length === 0) {
    candidates.push({
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
    });
  }

  for (const c of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 14000);
    try {
      const userContent: unknown = images.length > 0
        ? [
            { type: "text", text: promptText },
            ...images.map((im) => ({
              type: "image_url",
              image_url: { url: `data:${im.mimeType || "image/jpeg"};base64,${im.base64}` },
            })),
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

function isTransientAiError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err || "");
  if (/RESOURCE_EXHAUSTED|429|PERMISSION_DENIED|403|API_KEY_INVALID|NOT_FOUND|404/i.test(raw)) {
    return false;
  }
  return /500|502|503|504|UNAVAILABLE|INTERNAL|overloaded|ECONNRESET|ETIMEDOUT|fetch failed|network|socket|empty/i.test(raw);
}

function translateGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || "Unknown error");
  if (/Timeout/i.test(raw)) {
    return {
      status: 504,
      message: "Koneksi AI terlalu lama (>12 detik). Coba ulangi atau tambahkan cadangan di Pengaturan → Bot & AI.",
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
      message: "Kuota AI sedang penuh sementara. Sistem otomatis berpindah ke cadangan di Pengaturan → Bot & AI.",
    };
  }
  if (/503|UNAVAILABLE|overloaded|500|INTERNAL/i.test(raw)) {
    return {
      status: 503,
      message: "Server AI sedang padat sebentar. Coba kirim ulang sekali lagi ya.",
    };
  }
  if (/413|too large|payload/i.test(raw)) {
    return {
      status: 413,
      message: "Ukuran foto terlalu besar. Coba kirim 1 foto dulu atau kompres dari galeri.",
    };
  }
  if (/INVALID_ARGUMENT|400|image|mime/i.test(raw)) {
    return {
      status: 400,
      message: "Foto belum bisa dibaca oleh AI. Coba foto ulang yang lebih terang atau kirim format JPG/PNG.",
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

  const images: AssistantImageInput[] = [];
  if (Array.isArray(input.images) && input.images.length > 0) {
    for (const im of input.images.slice(0, 4)) {
      if (im && im.base64) {
        images.push({ base64: im.base64, mimeType: im.mimeType || "image/jpeg" });
      }
    }
  } else if (input.imageBase64 && input.imageMimeType) {
    images.push({ base64: input.imageBase64, mimeType: input.imageMimeType });
  }

  const combinedText = [textFromVoice, input.text?.trim() || ""].filter(Boolean).join(" ").trim();
  if (input.audioBase64 && !useRawAudioFallback && !combinedText && images.length === 0) {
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
  } else if (input.audioBase64 && images.length > 0) {
    promptPieces.push("Dengarkan suara dan analisa semua foto terlampir.");
  } else if (input.audioBase64) {
    promptPieces.push("Dengarkan suara dan ekstrak aksi kasir.");
  } else if (images.length > 0) {
    promptPieces.push(images.length > 1 ? `Baca ${images.length} foto nota belanja atau produk ini.` : "Baca foto nota belanja atau produk ini.");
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
    for (const im of images) {
      parts.push({
        type: "image",
        mime_type: im.mimeType,
        data: im.base64,
      });
    }
    parts.push({ type: "text", text: promptText });

    const callPrimary = async (useMinimalThinking: boolean) => {
      const payload: Record<string, unknown> = {
        model: "gemini-3.5-flash-lite",
        input: parts as never,
        system_instruction: sysPrompt,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: ACTION_SCHEMA as never,
        },
        store: false,
      };
      if (useMinimalThinking) {
        payload.generation_config = { thinking_level: "minimal" };
      }
      const timeoutMs = images.length > 0 || useRawAudioFallback ? 20000 : 14000;
      const interaction = await withTimeout(
        ai.interactions.create(payload as never, { retries: { strategy: "none" }, timeout_ms: timeoutMs - 1000 }),
        timeoutMs,
        "Gemini Flash Lite",
      );
      const rawOut = (interaction.output_text || "").trim();
      if (!rawOut) throw new Error("empty response");
      return extractJsonObject(rawOut);
    };

    try {
      const parsed = await callPrimary(true);
      return normalizeParsedResult(parsed, combinedText, "Gemini Flash Lite", startedAt);
    } catch (err) {
      lastErr = err;
      const rawErr = err instanceof Error ? err.message : String(err || "");
      console.error("[assistant] primary attempt 1 failed:", rawErr.slice(0, 300));
      if (isTransientAiError(err)) {
        await new Promise((r) => setTimeout(r, 450));
        try {
          const parsed = await callPrimary(true);
          return normalizeParsedResult(parsed, combinedText, "Gemini Flash Lite", startedAt);
        } catch (err2) {
          lastErr = err2;
          console.error("[assistant] primary attempt 2 failed:", (err2 instanceof Error ? err2.message : String(err2 || "")).slice(0, 300));
        }
      } else if (/INVALID_ARGUMENT|thinking/i.test(rawErr)) {
        try {
          const parsed = await callPrimary(false);
          return normalizeParsedResult(parsed, combinedText, "Gemini Flash Lite", startedAt);
        } catch (err2) {
          lastErr = err2;
          console.error("[assistant] primary fallback-no-thinking failed:", (err2 instanceof Error ? err2.message : String(err2 || "")).slice(0, 300));
        }
      }
    }
  } else {
    lastErr = new Error("API key AI belum tersedia di server (Settings > Secrets).");
  }

  // Step 3: Automatic server-side failover to env-configured router (9Router / OpenRouter / Groq)
  const fallback = await runEnvFallbackProvider(promptText, sysPrompt, images);
  if (fallback) {
    return normalizeParsedResult(fallback.parsed, combinedText, fallback.provider, startedAt);
  }

  const mapped = translateGeminiError(lastErr);
  throw Object.assign(new Error(mapped.message), { httpStatus: mapped.status });
}

// Fast-fail cooldown cache so Free Tier 429 doesn't stall every reply for 32 seconds
let ttsCooldownUntil = 0;

function cleanTextForSpeech(raw: string): string {
  return String(raw || "")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s*[•·]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

export async function synthesizeIndonesianSpeech(text: string): Promise<{ audioBase64: string; mimeType: string }> {
  if (!process.env.GEMINI_API_KEY) {
    throw Object.assign(new Error("API key AI belum tersedia di server."), { httpStatus: 503 });
  }
  const now = Date.now();
  if (ttsCooldownUntil > now) {
    const retryAfterSec = Math.max(30, Math.round((ttsCooldownUntil - now) / 1000));
    throw Object.assign(new Error("Kuota suara natural harian sedang penuh."), {
      httpStatus: 429,
      quotaExhausted: true,
      retryAfterSec,
    });
  }
  const cleanText = cleanTextForSpeech(text);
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
      }, { retries: { strategy: "none" }, timeout_ms: 9000 }),
      10000,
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
    const raw = err instanceof Error ? err.message : String(err || "");
    if (/RESOURCE_EXHAUSTED|429|Rate limit/i.test(raw)) {
      // Cache cooldown for 30 minutes so subsequent requests fail in 0ms
      ttsCooldownUntil = Date.now() + 30 * 60 * 1000;
      throw Object.assign(new Error("Kuota suara natural harian sedang penuh."), {
        httpStatus: 429,
        quotaExhausted: true,
        retryAfterSec: 1800,
      });
    }
    const mapped = translateGeminiError(err);
    throw Object.assign(new Error(mapped.message), { httpStatus: mapped.status });
  }
}

export interface ManagerDiscussionInput {
  text: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  imageBase64?: string;
  imageMimeType?: string;
  snapshot?: Record<string, unknown>;
}

export interface ManagerDiscussionResult {
  replyText: string;
  transcript?: string;
  provider: string;
  latencyMs: number;
}

function buildManagerSystemPrompt(snapshot: Record<string, unknown> = {}): string {
  let snapJson = "{}";
  try {
    snapJson = JSON.stringify(snapshot).slice(0, 7500);
  } catch {
    snapJson = "{}";
  }
  return `Kamu adalah Asisten Manajer Keuangan & Strategi untuk toko UMKM "AW Store" (partner diskusi Bos/Pemilik).
Gaya komunikasi:
- Bahasa Indonesia santai, jujur, hangat, tegas tapi TIDAK kaku/menggurui.
- Langsung pakai angka asli toko dari SNAPSHOT di bawah (sebut angka Rupiah nyata!).
- Format rapi, mudah dibaca di layar HP (poin singkat, tebal pada angka/verdict penting, hindari paragraf tembok).

Prinsip bisnis fleksibel dunia nyata:
1. Di toko kecil, uang tunai di laci/rekening sering bercampur dengan uang titipan (konsinyasi), uang pinjaman, dan utang luar pemilik. JANGAN melarang pemilik secara kaku saat ada tagihan mendadak — selalu jelaskan **dampak jujurnya** terhadap Uang Napas, Modal Putar, dan Sisa Profit, lalu tawarkan **Opsi A / B / C** yang paling menyelamatkan toko sekaligus menurunkan utang.
2. Bedakan **Ambil Pribadi / Keluarga (Prive)** = potongan dari jatah profit bersih (dihitung HPP), vs **Barang Rusak / Susut** = kerugian usaha (mengurangi laba bersih).
3. Saat mengevaluasi **Pinjaman Baru / Bunga** (termasuk dari screenshot penawaran pinjaman yang dilampirkan): baca pokok, bunga/biaya admin, tenor, total bayar, dan cicilan/bulan. Hitung rasionya terhadap Laba Bersih rata-rata toko, sebut bahwa kas toko memang langsung bertambah sebesar pokok cair, lalu beri verdict tegas: **AMAN / BERAT / BAHAYA** beserta alasan & saran pemakaian modal.
4. Saat mengevaluasi **Produk Baru**: hitung margin/pcs, margin %, perkiraan balik modal, dan sarankan apakah cocok dibeli sekarang atau tunggu dulu melihat kondisi Uang Napas.
5. Saat diminta **Prioritas Belanja / Strategi**: utamakan barang cepat muter & stok menipis, tahan dulu barang lambat laku / stok mengendap bila Uang Napas tipis.

DATA ASLI TOKO SAAT INI (SNAPSHOT JSON):
${snapJson}`;
}

export async function runManagerDiscussion(input: ManagerDiscussionInput): Promise<ManagerDiscussionResult> {
  const startedAt = Date.now();
  const sysPrompt = buildManagerSystemPrompt(input.snapshot || {});
  const histText = (input.history || [])
    .slice(-10)
    .map((m) => `${m.role === "user" ? "Bos" : "Manajer AI"}: ${m.text}`)
    .join("\n\n");

  let voiceTranscript = "";
  let rawAudioFallback = false;
  if (input.audioBase64 && input.audioMimeType && process.env.GEMINI_API_KEY) {
    try {
      voiceTranscript = await transcribeAudioFast(input.audioBase64, input.audioMimeType, {
        storeName: String((input.snapshot as { storeName?: string } | undefined)?.storeName || "AW Store"),
        products: [],
      });
    } catch {
      rawAudioFallback = true;
    }
  } else if (input.audioBase64 && input.audioMimeType) {
    rawAudioFallback = true;
  }

  const combinedInputText = [voiceTranscript, input.text?.trim() || ""].filter(Boolean).join(" ").trim();
  const promptPieces: string[] = [];
  if (histText) promptPieces.push(`Riwayat Diskusi Sebelumnya:\n${histText}`);
  if (combinedInputText) {
    promptPieces.push(`Pertanyaan / Kondisi Bos Sekarang:\n${combinedInputText}`);
  } else if (input.audioBase64) {
    promptPieces.push("Dengarkan rekaman suara Bos ini dan jawab sebagai Asisten Manajer Keuangan AW Store memakai angka nyata dari SNAPSHOT.");
  } else if (input.imageBase64) {
    promptPieces.push("Analisa screenshot/foto ini (penawaran pinjaman/bunga, promo supplier, atau riset produk baru) terhadap kondisi keuangan asli toko sekarang.");
  }
  const promptText = promptPieces.join("\n\n");

  // Optional pool of server-side Gemini keys (GEMINI_API_KEY + comma-separated GEMINI_API_KEYS)
  const geminiKeys = Array.from(
    new Set(
      [
        process.env.GEMINI_API_KEY || "",
        ...String(process.env.GEMINI_API_KEYS || "").split(","),
      ]
        .map((k) => k.trim())
        .filter(Boolean),
    ),
  );

  if (geminiKeys.length > 0) {
    const parts: Array<Record<string, unknown>> = [];
    if (rawAudioFallback && input.audioBase64 && input.audioMimeType) {
      parts.push({
        type: "audio",
        mime_type: input.audioMimeType,
        data: input.audioBase64,
      });
    }
    if (input.imageBase64) {
      parts.push({
        type: "image",
        mime_type: input.imageMimeType || "image/jpeg",
        data: input.imageBase64,
      });
    }
    parts.push({ type: "text", text: promptText });

    const models = ["gemini-3.5-flash-lite", "gemini-helium"];
    for (let kIdx = 0; kIdx < geminiKeys.length; kIdx++) {
      const client = kIdx === 0 && geminiKeys[0] === process.env.GEMINI_API_KEY
        ? ai
        : new GoogleGenAI({ apiKey: geminiKeys[kIdx], httpOptions: { headers: { "User-Agent": "aistudio-build" }, retryOptions: { attempts: 1 } } });
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const interaction = await withTimeout(
              client.interactions.create({
                model,
                input: parts as never,
                system_instruction: sysPrompt,
                store: false,
              } as never, { retries: { strategy: "none" }, timeout_ms: 20000 }),
              22000,
              `Manajer AI (${model})`,
            );
            const replyText = (interaction.output_text || "").trim();
            if (replyText) {
              return {
                replyText,
                transcript: voiceTranscript || undefined,
                provider: `${model === "gemini-helium" ? "Gemini Flash" : "Gemini Flash Lite"}${geminiKeys.length > 1 ? ` (#${kIdx + 1})` : ""}`,
                latencyMs: Date.now() - startedAt,
              };
            }
            break;
          } catch (err) {
            const rawMsg = err instanceof Error ? err.message : String(err);
            console.error(`[manager] key#${kIdx + 1} ${model} attempt ${attempt + 1} failed:`, rawMsg.slice(0, 240));
            if (/429|RESOURCE_EXHAUSTED|403|PERMISSION_DENIED/i.test(rawMsg)) {
              break;
            }
            if (attempt === 0 && isTransientAiError(err)) {
              await new Promise((r) => setTimeout(r, 500));
              continue;
            }
            break;
          }
        }
      }
    }
  }

  // Fallback to env-configured OpenAI-compatible router (9Router / OpenRouter / Groq)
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
  if (process.env.GROQ_API_KEY && !input.imageBase64) {
    candidates.push({
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
    });
  }
  for (const c of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 18000);
    try {
      const userContent: unknown = input.imageBase64
        ? [
            { type: "text", text: promptText },
            { type: "image_url", image_url: { url: `data:${input.imageMimeType || "image/jpeg"};base64,${input.imageBase64}` } },
          ]
        : promptText;
      const resp = await fetch(c.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${c.key}` },
        body: JSON.stringify({
          model: c.model,
          messages: [
            { role: "system", content: sysPrompt },
            { role: "user", content: userContent },
          ],
          temperature: 0.35,
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const replyText = (data?.choices?.[0]?.message?.content || "").trim();
      if (replyText) {
        return { replyText, provider: c.name, latencyMs: Date.now() - startedAt };
      }
    } catch {
      // try next fallback
    } finally {
      clearTimeout(timer);
    }
  }

  throw Object.assign(new Error("Manajer AI sedang sibuk sementara. Coba kirim ulang sebentar lagi."), { httpStatus: 503 });
}

