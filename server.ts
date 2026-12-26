import "dotenv/config";
import express from "express";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import {
  normalizeAiScanDetections,
  normalizeUnmatchedItems,
  type ScanProductLite,
} from "./src/utils/aiScan.ts";

const app = express();
app.use(express.json({ limit: "8mb" }));

const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

app.get("/api/health", (_req, res) => {
  const hasKey = !!(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY");
  res.json({ ok: true, aiScanConfigured: hasKey });
});

app.post("/api/scan-products", async (req, res) => {
  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({
      error: "Layanan AI belum aktif. Pastikan GEMINI_API_KEY sudah diatur di Settings > Secrets.",
    });
    return;
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const rawBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.trim() : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "image/jpeg";
  const rawCatalog = Array.isArray(body.catalog) ? body.catalog : [];

  if (!rawBase64 || rawBase64.length < 100) {
    res.status(400).json({ error: "Foto tidak valid atau kosong." });
    return;
  }
  if (!ALLOWED_MIMES.has(mimeType)) {
    res.status(400).json({ error: "Format foto tidak didukung. Gunakan JPG, PNG, atau WebP." });
    return;
  }
  if (rawBase64.length > 7_500_000) {
    res.status(413).json({ error: "Ukuran foto terlalu besar. Coba jepret ulang." });
    return;
  }

  const cleanCatalog: ScanProductLite[] = [];
  for (const item of rawCatalog) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as { id?: unknown }).id || "").trim();
    const name = String((item as { name?: unknown }).name || "").trim().slice(0, 80);
    if (!id || !name) continue;
    const cat = String((item as { category?: unknown }).category || "").trim().slice(0, 40);
    const price = Number((item as { price?: unknown }).price);
    cleanCatalog.push({
      id,
      name,
      category: cat || undefined,
      price: Number.isFinite(price) && price > 0 ? Math.round(price) : undefined,
    });
    if (cleanCatalog.length >= 1000) break;
  }

  if (cleanCatalog.length === 0) {
    res.status(400).json({ error: "Daftar produk toko kosong." });
    return;
  }

  const catalogLines = cleanCatalog
    .map((p) => `${p.id}|${p.name}${p.category ? `|${p.category}` : ""}`)
    .join("\n");

  const systemInstruction = [
    "Anda adalah asisten pengenal produk toko kelontong Indonesia untuk kasir.",
    "Tugas: lihat SEMUA produk fisik yang tampak jelas di foto meja kasir, hitung jumlah tiap jenis produk (qty), dan cocokkan HANYA dengan daftar katalog (format: id|nama|kategori).",
    "Aturan wajib:",
    "1. Untuk `items`, HANYA gunakan `productId` persis dari daftar katalog. Jangan pernah mengarang id.",
    "2. Jika satu produk tampak 2 atau 3 buah identik, gabungkan jadi 1 baris dengan `qty` sesuai jumlahnya.",
    "3. Beri `confidence`: 'tinggi' jika merek/tulisan/varian sangat jelas, 'sedang' jika cukup yakin, 'rendah' jika kemasannya mirip varian lain, terhalang, atau agak buram (tambahkan `note` singkat Bahasa Indonesia).",
    "4. Jika ada barang di foto yang jelas terlihat tapi tidak ada di katalog (atau tidak bisa dicocokkan sama sekali), masukkan ke `unmatched` dengan label singkat Bahasa Indonesia.",
    "5. Abaikan objek bukan barang dagangan (tangan, meja, HP, kalkulator, dompet, uang, latar belakang).",
  ].join("\n");

  try {
    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      store: false,
      system_instruction: systemInstruction,
      generation_config: { thinking_level: "low" },
      input: [
        {
          type: "image",
          mime_type: mimeType,
          data: rawBase64,
        },
        {
          type: "text",
          text: `Cocokkan semua barang di foto ini dengan katalog berikut (id|nama|kategori):\n${catalogLines}`,
        },
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  productId: { type: "string", description: "Exact product id from catalog" },
                  qty: { type: "integer", description: "Quantity counted in photo (>= 1)" },
                  confidence: { type: "string", enum: ["tinggi", "sedang", "rendah"] },
                  note: { type: "string", description: "Short Indonesian note if uncertain" },
                },
                required: ["productId", "qty", "confidence"],
              },
            },
            unmatched: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  label: { type: "string", description: "Short Indonesian description of unrecognized product" },
                  qty: { type: "integer" },
                },
                required: ["label", "qty"],
              },
            },
          },
          required: ["items", "unmatched"],
        },
      },
    });

    const rawText = interaction.output_text?.trim() || "{}";
    let parsed: { items?: unknown[]; unmatched?: unknown[] } = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      res.status(502).json({ error: "Respons AI tidak dapat dibaca. Coba jepret ulang dengan cahaya lebih terang." });
      return;
    }

    const items = normalizeAiScanDetections((parsed.items || []) as never[], cleanCatalog);
    const unmatched = normalizeUnmatchedItems(parsed.unmatched || []);
    res.json({ items, unmatched });
  } catch (err: unknown) {
    const status = (err as { status?: number; code?: number })?.status || (err as { code?: number })?.code || 500;
    const msg = String((err as { message?: string })?.message || err || "");
    if (status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
      res.status(403).json({
        error: "Kunci API Gemini belum valid atau tidak memiliki izin. Periksa di panel Settings > Secrets.",
      });
      return;
    }
    if (status === 400) {
      res.status(400).json({
        error: "Foto atau daftar produk tidak dapat diproses AI. Coba jepret ulang dengan cahaya lebih terang.",
      });
      return;
    }
    if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
      res.status(429).json({
        error: "Kuota scan AI sedang penuh sementara. Tunggu sebentar atau cek kuota di Settings > Secrets.",
      });
      return;
    }
    console.error("[scan-products] Gemini error:", msg);
    res.status(500).json({ error: "Gagal menganalisis foto produk. Pastikan koneksi stabil lalu coba lagi." });
  }
});

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
