/* Asisten AI Kasir AW Store — Suara, Foto Nota, Multi-Aksi, Kamus Alias, Audit/Undo, & Telegram Bridge */
(function () {
  "use strict";

  const AI_STYLE_ID = "aw-assistant-styles";
  const ORB_POS_KEY = "awstore:ai-orb-pos";
  const MUTE_KEY = "awstore:ai-tts-muted";
  const ALIAS_STORAGE_KEY = "ai-assistant-aliases";
  const LOG_STORAGE_KEY = "ai-assistant-log";
  const ROUTER_STORAGE_KEY = "awstore:ai-router-providers";
  const ROUTER_STRATEGY_KEY = "awstore:ai-router-strategy";
  const MANAGER_CACHE_KEY = "awstore:manager-snap-cache";
  const VOICE_MODE_KEY = "awstore:ai-voice-mode";
  const TTS_MODE_KEY = "awstore:ai-tts-mode";

  const DEFAULT_PROVIDERS = [
    {
      id: "server-aw",
      name: "Server AW Store (Gemini Flash Lite)",
      type: "server",
      enabled: true,
    },
  ];

  const ROUTER_PRESETS = [
    { label: "Gemini API", type: "openai", name: "Gemini API", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-3.5-flash-lite" },
    { label: "OpenRouter", type: "openai", name: "OpenRouter Gratis", baseUrl: "https://openrouter.ai/api/v1/chat/completions", model: "openrouter/free" },
    { label: "Groq", type: "openai", name: "Groq Gratis", baseUrl: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile" },
    { label: "9Router", type: "openai", name: "9Router Lokal", baseUrl: "http://localhost:20128/v1/chat/completions", model: "auto" },
    { label: "Custom", type: "openai", name: "Provider Custom", baseUrl: "", model: "" },
  ];

  function shouldFailoverStatus(status) {
    return status === 401 || status === 403 || status === 404 || status === 408 || status === 429 || (status >= 500 && status <= 599);
  }

  function computeCooldownMs(status) {
    if (status === 429) return 60000;
    if (status === 404) return 600000;
    if (status === 401 || status === 403) return 300000;
    return 20000;
  }

  function orderProviders(providers, cooldownMap, strategy, rrCursor) {
    const now = Date.now();
    const enabled = (Array.isArray(providers) ? providers : []).filter((p) => p && p.enabled);
    let ready = enabled.filter((p) => !(cooldownMap[p.id] > now));
    if (strategy === "round_robin" && ready.length > 1) {
      const start = Math.abs(Number(rrCursor) || 0) % ready.length;
      ready = ready.slice(start).concat(ready.slice(0, start));
    }
    const cooling = enabled
      .filter((p) => cooldownMap[p.id] > now)
      .sort((a, b) => (cooldownMap[a.id] || 0) - (cooldownMap[b.id] || 0));
    return ready.concat(cooling);
  }

  async function callOpenAiCompatibleProvider(prov, { text, history, images, sysPrompt, signal, temperature }) {
    const startedAt = Date.now();
    const base = String(prov.baseUrl || "").trim().replace(/\/+$/, "");
    if (!base) {
      const err = new Error("URL endpoint provider belum diisi.");
      err.status = 400;
      throw err;
    }
    const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const headers = { "Content-Type": "application/json" };
    if (prov.apiKey) headers.Authorization = `Bearer ${prov.apiKey}`;
    if (/openrouter\.ai/i.test(url)) {
      headers["HTTP-Referer"] = window.location.origin || "https://awstore.local";
      headers["X-Title"] = "AW Store Kasir";
    }
    const imgs = Array.isArray(images) ? images : [];
    const userText = [
      history && history.length
        ? "Konteks:\n" + history.map((m) => `${m.role === "user" ? "U" : "A"}: ${m.text}`).join("\n")
        : "",
      text ? text : imgs.length ? "Analisa foto/gambar terlampir." : "",
    ].filter(Boolean).join("\n\n");
    const userContent = imgs.length > 0
      ? [
          { type: "text", text: userText || "Analisa foto/gambar terlampir." },
          ...imgs.map((im) => ({
            type: "image_url",
            image_url: { url: `data:${im.mimeType || "image/jpeg"};base64,${im.base64}` },
          })),
        ]
      : userText;
    const body = {
      model: String(prov.model || "auto").trim(),
      messages: [
        { role: "system", content: sysPrompt },
        { role: "user", content: userContent },
      ],
      temperature: typeof temperature === "number" ? temperature : 0.1,
    };
    const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    let data = {};
    try { data = await resp.json(); } catch (e) {}
    if (!resp.ok) {
      const err = new Error((data && data.error && (data.error.message || data.error)) || `HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    const raw = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    return { raw, provider: prov.name || prov.model || "Provider Cadangan", latencyMs: Date.now() - startedAt };
  }

  function extractJsonObj(raw) {
    const s = String(raw || "").trim();
    if (!s) return {};
    try {
      const d = JSON.parse(s);
      if (d && typeof d === "object" && !Array.isArray(d)) return d;
    } catch (e) {}
    const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      try {
        const d = JSON.parse(fenced[1].trim());
        if (d && typeof d === "object" && !Array.isArray(d)) return d;
      } catch (e) {}
    }
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        const d = JSON.parse(s.slice(start, end + 1));
        if (d && typeof d === "object" && !Array.isArray(d)) return d;
      } catch (e) {}
    }
    return {};
  }

  function buildCompactClientSysPrompt(ctx) {
    const mode = ctx && ctx.mode === "bos" ? "bos" : "karyawan";
    const storeName = (ctx && ctx.storeName) || "AW Store";
    const products = ((ctx && ctx.products) || [])
      .slice(0, 150)
      .map((p) => `${p.id}|${p.name}|${p.price}${mode === "bos" && p.hpp ? `|h:${p.hpp}` : ""}${p.stock !== undefined ? `|s:${p.stock}` : ""}`)
      .join("\n");
    const wallets = mode === "bos"
      ? ((ctx && ctx.wallets) || []).slice(0, 25).map((w) => `${w.id}|${w.name}|t:${w.cash}|d:${w.digital}`).join("\n")
      : "kas-aw-store|Kas AW Store";
    const aliases = Object.entries((ctx && ctx.aliases) || {}).slice(0, 80).map(([k, v]) => `${k}=>${v}`).join(", ");
    const stats = mode === "bos" && ctx && ctx.todayStats
      ? `Stats: omzet=${ctx.todayStats.omzet || 0}, trx=${ctx.todayStats.salesCount || 0}, tunai=${ctx.todayStats.tunai || 0}, nonTunai=${ctx.todayStats.nonTunai || 0}, keluar=${ctx.todayStats.pengeluaran || 0}, profit=${ctx.todayStats.profit || 0}`
      : "Mode KARYAWAN: jangan sebut HPP/profit/dompet pribadi.";
    return `Asisten Kasir ${storeName} (Bahasa Indonesia ramah, singkat, cepat, presisi).
MODE: ${mode.toUpperCase()} | ${stats}
PRODUK (id|nama|jual|h:hpp|s:stok):
${products || "(kosong)"}
ALIAS: ${aliases || "-"}
DOMPET (id|nama|t:tunai|d:digital):
${wallets}

BALAS HANYA JSON valid:
{"transcript":"...","replyText":"maks 2 kalimat","clarifyQuestion":"","needsOwnerPin":false,"actions":[{"type":"add_to_cart|record_pribadi|add_wallet_tx|adjust_wallet|purchase_stock|create_product|update_product_price|adjust_stock|record_piutang|pay_piutang|add_note|check_info|delete_tx|learn_alias","summary":"...","customerName":"","targetStock":0,"stockDelta":0,"paymentMethod":"tunai|transfer","sumber":"laci|saldo|modal|cadangan","items":[{"productId":"","spokenName":"","productName":"","shopName":"","qty":1,"spokenPrice":0,"isiPcs":1,"lineSubtotal":0,"unitCost":0}],"penerima":"","kind":"keluar","pocket":"tunai","toPocket":"saldo","walletId":"","walletName":"","amount":0,"category":"","note":"","infoTopic":"price|hpp|stock|sales_today|profit|wallets|low_stock|pribadi_today|daily_recap|purchases|expenses|transactions|piutang|utang|notes","dateRange":"today|yesterday|week|month","supplierQuery":"","productQuery":"","targetCash":0,"targetDigital":0}]}
ATURAN ANTI SALAH BARANG: Jangan memaksa productId jika merek/varian beda ("teh pucuk" vs "Teh Gelas"), nama umum ("permen karet" vs "Big Babol"), atau ada banyak varian ("es krim"). Kosongkan productId, tulis spokenName persis ucapan user, isi spokenPrice jika harga disebut (jangan masukkan harga ke qty), dan tanya lewat clarifyQuestion.
ATURAN: cocokkan salah ucap suara ke PRODUK/ALIAS terdekat. 1 kalimat boleh multi-action. "25rb"=25000, "1,5jt"=1500000. NOTA SHOPEE: gabung semua barang ke 1 purchase_stock (jangan spam create_product kosong!); isi sumber:"saldo" bila bayar Shopee/transfer/QRIS/bank; isi shopName per barang bila terlihat, totalCost=total bayar, isiPcs=isi pack ("20pcs"->20), lineSubtotal=subtotal baris sebelum ongkir. Jika user revisi draft di [Draft: ...], JANGAN minta kirim ulang foto! Kasbon baru->"record_piutang" (customerName, amount, opsional items). Bayar/lunas kasbon->"pay_piutang" (customerName, amount=0 bila lunas semua, paymentMethod). Koreksi stok/rusak tanpa kas->"adjust_stock" (productName, targetStock atau stockDelta, note, isLoss:true bila rusak/pecah/hilang/kedaluwarsa/susut). Untuk pertanyaan belanja/pembelian pakai infoTopic:"purchases", pengeluaran:"expenses", daftar laku:"transactions", kasbon:"piutang", utang:"utang", catatan:"notes", modal/HPP:"hpp". Jika MODE=KARYAWAN dan diminta hapus/saldo/stok/hpp/profit/purchases/expenses/utang/adjust_stock -> needsOwnerPin:true.`;
  }

  function guessIsiPcsFromName(name) {
    const m = String(name || "").match(/(?:^|\s)(\d{1,4})\s*(?:pcs|pc|biji|buah|btg|batang|isi)\b/i);
    const n = m ? Number(m[1]) : 1;
    return n >= 2 && n <= 1000 ? n : 1;
  }

  function allocateBatchHppClient(items, grandTotalOverride) {
    const clean = (Array.isArray(items) ? items : []).map((it) => ({
      name: String(it.productName || it.spokenName || it.name || "").trim(),
      totalPcs: Math.max(1, Math.round(Number(it.totalPcs) || 1)),
      lineSubtotal: Math.max(0, Math.round(Number(it.lineSubtotal) || 0)),
    }));
    if (!clean.length) return { rawSubtotal: 0, effectiveTotal: 0, extraFee: 0, rows: [] };
    const rawSubtotal = clean.reduce((s, r) => s + r.lineSubtotal, 0);
    const override = Math.round(Number(grandTotalOverride) || 0);
    const effectiveTotal = override > 0 ? override : rawSubtotal;
    const extraFee = effectiveTotal - rawSubtotal;
    if (extraFee === 0) {
      return {
        rawSubtotal,
        effectiveTotal,
        extraFee: 0,
        rows: clean.map((r) => ({ ...r, extraFeeShare: 0, allocatedTotal: r.lineSubtotal, hppPerPcs: Math.round(r.lineSubtotal / r.totalPcs) })),
      };
    }
    let distributed = 0;
    let largestIdx = 0;
    let largestVal = -1;
    const rows = clean.map((r, idx) => {
      const weight = rawSubtotal > 0 ? r.lineSubtotal / rawSubtotal : 1 / clean.length;
      const share = Math.round(extraFee * weight);
      distributed += share;
      const refVal = rawSubtotal > 0 ? r.lineSubtotal : r.totalPcs;
      if (refVal > largestVal) { largestVal = refVal; largestIdx = idx; }
      const allocatedTotal = Math.max(0, r.lineSubtotal + share);
      return { ...r, extraFeeShare: share, allocatedTotal, hppPerPcs: Math.round(allocatedTotal / r.totalPcs) };
    });
    const remainder = extraFee - distributed;
    if (remainder !== 0 && rows[largestIdx]) {
      rows[largestIdx].extraFeeShare += remainder;
      rows[largestIdx].allocatedTotal = Math.max(0, rows[largestIdx].lineSubtotal + rows[largestIdx].extraFeeShare);
      rows[largestIdx].hppPerPcs = Math.round(rows[largestIdx].allocatedTotal / rows[largestIdx].totalPcs);
    }
    return { rawSubtotal, effectiveTotal, extraFee, rows };
  }

  function normalizePurchaseDraftItems(rawItems) {
    return (Array.isArray(rawItems) ? rawItems : []).map((it, idx) => {
      const label = String(it.productName || it.spokenName || "Barang Baru").trim();
      const rawReceiptName = String(it.rawReceiptName || it.spokenName || label).trim();
      const qtyOrder = Math.max(1, Math.round(Number(it.qty) || 1));
      const isiRaw = Math.round(Number(it.isiPcs) || 0);
      const isiPcs = isiRaw >= 1 ? isiRaw : guessIsiPcsFromName(rawReceiptName || label);
      const totalPcs = Math.max(1, Math.round(Number(it.totalPcs) || qtyOrder * isiPcs));
      const unitCostRaw = Math.max(0, Math.round(Number(it.unitCost) || 0));
      const lineSubRaw = Math.max(0, Math.round(Number(it.lineSubtotal) || 0));
      const lineSubtotal = lineSubRaw > 0 ? lineSubRaw : unitCostRaw * qtyOrder;
      return {
        ...it,
        rowId: it.rowId || `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
        productName: label,
        spokenName: label,
        rawReceiptName,
        qty: qtyOrder,
        isiPcs,
        totalPcs,
        lineSubtotal,
        unitCost: unitCostRaw,
        shopName: String(it.shopName || "").trim(),
        suggestedPrice: Math.max(0, Math.round(Number(it.suggestedPrice || it.price) || 0)),
      };
    });
  }

  function inferPurchaseSumber(action, hintText) {
    const allowed = ["laci", "saldo", "modal", "cadangan"];
    const explicit = String((action && action.sumber) || "").toLowerCase().trim();
    if (allowed.includes(explicit)) return explicit;
    const itemShops = Array.isArray(action && action.items)
      ? action.items.map((it) => it && it.shopName).filter(Boolean).join(" ")
      : "";
    const txt = [
      action && action.supplierName,
      action && action.summary,
      action && action.note,
      itemShops,
      hintText,
    ].filter(Boolean).join(" ");
    if (/\b(modal\s*kulakan|kotak\s*modal|uang\s*modal)\b/i.test(txt)) return "modal";
    if (/\b(dana\s*cadangan|cadangan)\b/i.test(txt)) return "cadangan";
    if (/shopee|shopeepay|transfer|\btf\b|\bdana\b|\bovo\b|gopay|qris|rekening|\bbank\b|\bbca\b|\bbri\b|\bbni\b|mandiri|seabank|\bsaldo\b/i.test(txt)) return "saldo";
    return "laci";
  }

  function purchaseSumberLabel(sumber) {
    if (sumber === "saldo") return "Saldo / TF";
    if (sumber === "modal") return "Modal Kulakan";
    if (sumber === "cadangan") return "Cadangan";
    return "Laci Tunai";
  }

  function hasSpeechRecognition() {
    return typeof window !== "undefined" && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function injectAssistantStyles() {
    if (document.getElementById(AI_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = AI_STYLE_ID;
    style.textContent = `
      @keyframes awAiFloat {
        0%, 100% { transform: translateY(0px); }
        50% { transform: translateY(-4px); }
      }
      @keyframes awAiBlink {
        0%, 92%, 100% { transform: scaleY(1); }
        95% { transform: scaleY(0.1); }
      }
      @keyframes awAiPulseRing {
        0% { transform: scale(1); opacity: 0.7; }
        100% { transform: scale(1.65); opacity: 0; }
      }
      @keyframes awAiSpin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
      @keyframes awAiWave {
        0%, 100% { height: 5px; }
        50% { height: 15px; }
      }
      @keyframes awAiSlideUp {
        from { transform: translateY(18px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }
      .aw-ai-orb-idle { animation: awAiFloat 3.2s ease-in-out infinite; }
      .aw-ai-eye { transform-origin: center; animation: awAiBlink 4.5s infinite; }
      .aw-ai-pulse { animation: awAiPulseRing 1.3s ease-out infinite; }
      .aw-ai-spin { animation: awAiSpin 1.1s linear infinite; }
      .aw-ai-slide { animation: awAiSlideUp 0.22s ease-out; }
      .aw-ai-scroll::-webkit-scrollbar { width: 5px; }
      .aw-ai-scroll::-webkit-scrollbar-thumb { background: rgba(31,94,91,0.22); border-radius: 99px; }
    `;
    document.head.appendChild(style);
  }

  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const prev = [];
    const curr = [];
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
    }
    return prev[b.length];
  }

  function simScore(q, t) {
    if (!q || !t) return 0;
    if (q === t) return 1;
    if (t.includes(q)) return 0.85 + Math.min(0.14, (q.length / t.length) * 0.14);
    if (q.includes(t)) return 0.8 + Math.min(0.14, (t.length / q.length) * 0.14);
    const qt = q.split(" ").filter(Boolean);
    const tt = t.split(" ").filter(Boolean);
    let matchedWeight = 0;
    qt.forEach((a) => {
      let bestTok = 0;
      tt.forEach((b) => {
        if (b === a) bestTok = 1;
        else if (b.includes(a) || a.includes(b)) bestTok = Math.max(bestTok, 0.9);
        else if (a.length >= 4 && b.length >= 4) {
          const dist = levenshtein(a, b);
          if (dist <= 1) bestTok = Math.max(bestTok, 0.84);
          else if (dist === 2 && Math.max(a.length, b.length) >= 6) bestTok = Math.max(bestTok, 0.7);
        }
      });
      matchedWeight += bestTok;
    });
    const queryCoverage = qt.length ? matchedWeight / qt.length : 0;
    const editScore = Math.max(0, 1 - levenshtein(q, t) / Math.max(q.length, t.length));
    const lengthBonus = Math.min(0.08, (Math.min(qt.length, tt.length) / Math.max(1, tt.length)) * 0.08);
    return Math.max(queryCoverage * 0.88 + (queryCoverage >= 0.7 ? lengthBonus : 0), editScore * 0.88);
  }

  function matchProduct(spoken, productId, products, aliases) {
    const list = Array.isArray(products) ? products : [];
    if (productId) {
      const byId = list.find((p) => p.id === productId);
      if (byId) return byId;
    }
    const q = norm(spoken);
    if (!q) return null;
    if (aliases && aliases[q]) {
      const byAlias = list.find((p) => p.id === aliases[q]);
      if (byAlias) return byAlias;
    }
    const exact = list.find(
      (p) => norm(p.name) === q || (Array.isArray(p.barcodes) && p.barcodes.some((bc) => norm(bc) === q)),
    );
    if (exact) return exact;
    let best = null;
    let bestScore = 0;
    list.forEach((p) => {
      const sc = simScore(q, norm(p.name));
      if (sc > bestScore) {
        bestScore = sc;
        best = p;
      }
    });
    return bestScore >= 0.5 ? best : null;
  }

  // ===========================================================================
  // STRICT REAL-WORLD SPOKEN ITEM RESOLUTION (mirrored from assistantLogic.ts)
  // ===========================================================================
  const WARUNG_GENERIC_GROUPS = [
    { triggers: ["permen karet", "bubble gum", "chewing gum", "permen"], keywords: ["big babol", "bigbabol", "yosan", "relaxa", "kopiko", "mintz", "kis", "chupa", "fox", "alpenliebe", "mentos", "permen", "gum", "marbel", "milkita", "hexos", "blaster", "tamarind"], categories: ["permen", "candy", "manisan", "snack", "jajanan"] },
    { triggers: ["air mineral", "air putih", "air botol", "aqua"], keywords: ["aqua", "le minerale", "minerale", "vit", "ades", "cleo", "club", "crystalin", "pristine", "amidis", "air"], categories: ["minuman", "air"] },
    { triggers: ["mie instan", "mi instan", "mie", "mi"], keywords: ["indomie", "sedap", "sedaap", "sarimi", "supermi", "pop mie", "popmie", "mie", "sukses", "gaga", "lemonilo", "intermie"], categories: ["mie", "makanan", "sembako"] },
    { triggers: ["es krim", "eskrim", "ice cream", "es"], keywords: ["aice", "walls", "wall", "cornetto", "magnum", "feast", "paddle", "campina", "glico", "joyday", "es krim", "eskrim", "kiko", "pino", "mochi", "stik"], categories: ["es", "es krim", "ice cream", "frozen"] },
    { triggers: ["teh", "minuman teh", "teh botol", "es teh"], keywords: ["teh pucuk", "pucuk", "teh botol", "sosro", "teh gelas", "frestea", "ichi ocha", "fruit tea", "nu green", "golda", "teh kotak", "sariwangi", "tong tji", "teh", "javana"], categories: ["minuman", "teh"] },
    { triggers: ["kopi", "kopi saset", "kopi sachet", "kopi hitam", "kopi susu"], keywords: ["kapal api", "good day", "goodday", "abc", "torabika", "luwak", "nescafe", "kopiko", "indocafe", "top coffee", "pikopi", "kopi", "golda", "fresco"], categories: ["minuman", "kopi"] },
    { triggers: ["odol", "pasta gigi"], keywords: ["pepsodent", "ciptadent", "sensodyne", "colgate", "formula", "close up", "closeup", "kodomo", "pasta gigi", "odol"], categories: ["sabun", "perawatan", "mandi", "toiletries"] },
    { triggers: ["sampo", "shampoo", "shampo"], keywords: ["pantene", "sunsilk", "clear", "head", "lifebuoy", "rejoice", "dove", "zinc", "emeron", "tresemme", "sampo", "shampo", "shampoo"], categories: ["sabun", "perawatan", "mandi", "toiletries"] },
    { triggers: ["sabun cuci piring", "cuci piring"], keywords: ["sunlight", "mama lemon", "mamalemon", "ekonomi", "sparkling", "sabun piring", "cuci piring"], categories: ["sabun", "kebersihan", "rumah tangga"] },
    { triggers: ["deterjen", "sabun cuci", "sabun baju"], keywords: ["rinso", "attack", "daia", "soklin", "so klin", "surf", "jaz", "gentle gen", "molto", "downy", "deterjen", "sabun cuci"], categories: ["sabun", "kebersihan", "laundry"] },
    { triggers: ["obat nyamuk", "anti nyamuk"], keywords: ["baygon", "hit", "autan", "soffell", "vape", "tiga roda", "kingkong", "force magic", "obat nyamuk"], categories: ["kebersihan", "rumah tangga", "obat"] },
    { triggers: ["tisu", "tissue"], keywords: ["paseo", "nice", "jolly", "tessa", "multi", "montis", "livi", "tisu", "tissue"], categories: ["tisu", "rumah tangga", "atk"] },
    { triggers: ["chiki", "ciki", "snack", "cemilan", "makanan ringan"], keywords: ["taro", "chitato", "lays", "cheetos", "piattos", "qtela", "kusuka", "jetz", "chiki", "ciki", "french fries", "ring", "momogi", "nabati", "twisko", "potabee", "maxicorn", "krisbee"], categories: ["snack", "jajanan", "makanan ringan", "cemilan"] },
    { triggers: ["biskuit", "roti", "kue"], keywords: ["roma", "oreo", "better", "slai", "malkist", "regal", "khong guan", "nissin", "hatari", "sari roti", "aoka", "beng beng", "nextar", "good time", "biskuit", "roti", "wafer"], categories: ["roti", "biskuit", "snack", "kue"] },
    { triggers: ["rokok", "kretek"], keywords: ["sampoerna", "surya", "gudang garam", "djarum", "marlboro", "la ", "evo", "camel", "esse", "magnum", "dunhill", "juara", "gajah baru", "rokok", "bentoel", "diplomat", "samsu", "dji sam soe"], categories: ["rokok", "tembakau"] },
    { triggers: ["pulpen", "bolpen", "bolpoin", "pena"], keywords: ["standard", "joyko", "kenko", "faster", "snowman", "pilot", "faber", "ae7", "pulpen", "bolpen", "pena", "gel pen", "zebra"], categories: ["atk", "alat tulis", "pulpen"] },
    { triggers: ["korek", "mancis", "korek api"], keywords: ["tokai", "cricket", "m2000", "alfamart", "korek", "mancis"], categories: ["rokok", "rumah tangga", "lainnya"] },
    { triggers: ["susu", "susu kotak", "susu uht"], keywords: ["ultra", "indomilk", "frisian", "bendera", "dancow", "bear brand", "milo", "ovaltine", "real good", "milku", "cimory", "zee", "hilo", "susu"], categories: ["minuman", "susu"] },
  ];
  const SHORT_GENERIC_TERMS = new Set([
    "teh", "kopi", "mie", "mi", "es", "es krim", "eskrim", "susu", "air", "roti",
    "permen", "sabun", "sampo", "shampo", "rokok", "snack", "chiki", "ciki",
    "pulpen", "pena", "pensil", "buku", "tisu", "minyak", "gula", "biskuit",
    "wafer", "kue", "obat", "baterai", "korek", "plastik", "lakban", "spidol",
  ]);
  function matchesGenericGroup(q, p) {
    const pNorm = norm(p.name);
    const pCat = norm(p.category || "");
    for (let i = 0; i < WARUNG_GENERIC_GROUPS.length; i++) {
      const grp = WARUNG_GENERIC_GROUPS[i];
      const triggered = grp.triggers.some((tr) => q === tr || (tr.includes(" ") && q.includes(tr)));
      if (!triggered) continue;
      const kwHit = grp.keywords.some((kw) => pNorm.includes(kw));
      const catHit = (grp.categories || []).some((cat) => pCat && pCat.includes(cat));
      if (kwHit || catHit) return { matched: true, label: grp.triggers[0] };
    }
    return { matched: false, label: "" };
  }
  function checkPriceMismatch(spokenPrice, catalogPrice) {
    const sp = Math.round(Number(spokenPrice) || 0);
    const cp = Math.round(Number(catalogPrice) || 0);
    if (sp <= 0 || cp <= 0) return { mismatch: false, diff: 0 };
    const diff = sp - cp;
    const absDiff = Math.abs(diff);
    const pct = absDiff / Math.max(sp, cp);
    return { mismatch: absDiff > 500 && pct >= 0.15, diff };
  }
  function checkQtySanity(qty) {
    const n = Math.round(Number(qty) || 0);
    if (!Number.isFinite(n) || n <= 0) return { suspicious: true, warning: "Jumlah tidak valid." };
    if (n >= 50) {
      if (n >= 500 && n % 100 === 0) {
        return { suspicious: true, warning: `Jumlah ${n} pcs terlihat seperti nominal harga (${fmtRp(n)}) — cek kembali!` };
      }
      return { suspicious: true, warning: `Jumlah besar (${n} pcs) — pastikan tidak salah dengar.` };
    }
    return { suspicious: false, warning: "" };
  }
  function resolveSpokenProduct(spokenName, productId, productName, spokenPrice, products, aliasMap, manualConfirmed) {
    const list = Array.isArray(products) ? products : [];
    const aliasesObj = aliasMap || {};
    const qSpoken = norm(spokenName || productName || "");
    const qAiName = norm(productName || spokenName || "");
    const spPrice = Math.max(0, Math.round(Number(spokenPrice) || 0));

    if (manualConfirmed && productId) {
      const picked = list.find((p) => p.id === productId);
      if (picked) {
        return { status: "matched", best: picked, candidates: [{ product: picked, score: 1, reason: "Dipilih manual" }], confidence: 1, source: "manual", priceMismatch: false, priceDiff: 0, rejectedAiId: false, reason: "Dipilih manual" };
      }
    }
    if (!list.length || (!qSpoken && !qAiName && !productId)) {
      return { status: "not_found", best: null, candidates: [], confidence: 0, source: "none", priceMismatch: false, priceDiff: 0, rejectedAiId: false, reason: "Nama barang belum dikenali." };
    }
    const finish = (p, source, confidence, rejectedAiId, reason) => {
      const pm = checkPriceMismatch(spPrice, p.price);
      return {
        status: pm.mismatch ? "price_mismatch" : "matched",
        best: p,
        candidates: [{ product: p, score: confidence, reason: reason || source }],
        confidence: Number(confidence.toFixed(3)),
        source,
        priceMismatch: pm.mismatch,
        priceDiff: pm.diff,
        rejectedAiId: Boolean(rejectedAiId),
        reason: pm.mismatch ? `Harga disebut ${fmtRp(spPrice)}, di data ${fmtRp(p.price)}.` : (reason || ""),
      };
    };
    for (const k of [qSpoken, qAiName]) {
      if (k && aliasesObj[k]) {
        const byA = list.find((p) => p.id === aliasesObj[k]);
        if (byA) return finish(byA, "alias", 1, false, "Kamus alias toko");
      }
    }
    if (qSpoken) {
      const byBc = list.find((p) => Array.isArray(p.barcodes) && p.barcodes.some((bc) => norm(bc) === qSpoken));
      if (byBc) return finish(byBc, "barcode", 1, false, "Barcode cocok");
      const exact = list.find((p) => norm(p.name) === qSpoken);
      if (exact) return finish(exact, "exact", 1, false, "Nama sama persis");
    }
    let rejectedAiId = false;
    if (productId) {
      const byId = list.find((p) => p.id === productId);
      if (byId) {
        if (!qSpoken) return finish(byId, "verified_id", 0.9, false, "ID produk");
        const idSim = simScore(qSpoken, norm(byId.name));
        const spToks = canonicalReceiptTokens(qSpoken);
        const prToks = canonicalReceiptTokens(byId.name);
        const shared = spToks.filter((t) => prToks.includes(t));
        const conflict = spToks.length >= 2 && prToks.length >= 2 && shared.length < spToks.length &&
          spToks.some((t) => !prToks.includes(t) && t.length >= 4 && !prToks.some((pt) => levenshtein(t, pt) <= 1));
        const idPm = checkPriceMismatch(spPrice, byId.price);
        if (idSim >= 0.78 && !conflict && !idPm.mismatch && !SHORT_GENERIC_TERMS.has(qSpoken)) {
          const others = list.filter((p) => p.id !== byId.id).map((p) => simScore(qSpoken, norm(p.name))).sort((a, b) => b - a);
          if (!others.length || idSim - others[0] >= 0.14) {
            return finish(byId, "verified_id", Math.min(0.96, idSim), false, "Cocok nama & ID");
          }
        }
        rejectedAiId = true;
      } else {
        rejectedAiId = true;
      }
    }
    const qUse = qSpoken || qAiName;
    const qTokens = canonicalReceiptTokens(qUse);
    const isGenShort = SHORT_GENERIC_TERMS.has(qUse);
    const scored = [];
    list.forEach((p) => {
      if (!p || !p.id || !p.name) return;
      const pTokens = canonicalReceiptTokens(p.name);
      const sim = simScore(qUse, norm(p.name));
      let hits = 0;
      let conflicts = 0;
      qTokens.forEach((qt) => {
        const ok = pTokens.some((pt) => pt === qt || (qt.length >= 4 && pt.length >= 4 && levenshtein(qt, pt) <= 1));
        if (ok) hits += 1;
        else if (qt.length >= 3) conflicts += 1;
      });
      const gen = matchesGenericGroup(qUse, p);
      let score = sim;
      let reason = "Mirip nama";
      if (gen.matched) {
        score = Math.max(score, 0.58);
        if (score <= 0.62) reason = `Kategori "${gen.label}"`;
      }
      if (qTokens.length >= 2 && conflicts > 0 && hits < qTokens.length && !gen.matched) {
        score = Math.min(score, 0.52);
        reason = "Merek/varian beda";
      } else if (qTokens.length >= 2 && conflicts > 0 && hits > 0) {
        score = Math.min(score, 0.6);
        reason = "Merek/varian beda";
      }
      if (spPrice > 0 && Number(p.price) > 0 && (score >= 0.45 || gen.matched)) {
        const diff = Math.abs(spPrice - Number(p.price));
        const pct = diff / Math.max(spPrice, Number(p.price));
        const bonus = diff <= 200 || pct <= 0.05 ? 0.18 : pct <= 0.15 ? 0.08 : -0.06;
        score = Math.max(0, Math.min(0.95, score + bonus));
        if (bonus >= 0.15) reason = "Harga cocok";
      }
      if (score >= 0.44 || gen.matched) {
        scored.push({ product: p, score: Number(score.toFixed(3)), reason });
      }
    });
    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
      if (spPrice > 0) {
        const da = Math.abs((Number(a.product.price) || 0) - spPrice);
        const db = Math.abs((Number(b.product.price) || 0) - spPrice);
        if (da !== db) return da - db;
      }
      return String(a.product.name || "").localeCompare(String(b.product.name || ""));
    });
    if (!scored.length) {
      return { status: "not_found", best: null, candidates: [], confidence: 0, source: "none", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `"${spokenName || productName}" tidak ada di data produk.` };
    }
    const top = scored[0];
    const second = scored[1];
    const gap = second ? top.score - second.score : 1;
    if (top.reason.startsWith("Kategori ") && top.score < 0.72) {
      return { status: "ambiguous", best: null, candidates: scored.slice(0, 5), confidence: top.score, source: "generic", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `"${spokenName || productName}" tidak persis sama — maksudnya yang ini?` };
    }
    if (top.reason === "Merek/varian beda") {
      return { status: "ambiguous", best: null, candidates: scored.slice(0, 5), confidence: top.score, source: "fuzzy", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `"${spokenName || productName}" tidak ada persis — pilih agar harga tidak salah.` };
    }
    if (isGenShort && scored.length >= 2 && gap < 0.25) {
      return { status: "ambiguous", best: null, candidates: scored.slice(0, 5), confidence: top.score, source: "fuzzy", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `Ada ${scored.length} pilihan mirip "${spokenName || productName}" — pilih dulu.` };
    }
    if (second && gap < 0.14 && top.score < 0.92) {
      return { status: "ambiguous", best: null, candidates: scored.slice(0, 5), confidence: top.score, source: "fuzzy", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `Mirip lebih dari 1 produk — pilih yang sesuai.` };
    }
    if (top.score < 0.72) {
      return { status: "ambiguous", best: null, candidates: scored.slice(0, 5), confidence: top.score, source: "fuzzy", priceMismatch: false, priceDiff: 0, rejectedAiId, reason: `Belum yakin "${spokenName || productName}" — konfirmasi dulu.` };
    }
    return finish(top.product, "fuzzy", top.score, rejectedAiId, "Cocok otomatis");
  }
  function evaluateActionItemsSafety(items, products, aliasMap) {
    const list = Array.isArray(items) ? items : [];
    let resolvedCount = 0, ambiguousCount = 0, notFoundCount = 0, priceMismatchCount = 0, qtySuspiciousCount = 0, unresolvedRows = 0;
    const issues = [];
    list.forEach((it) => {
      const r = resolveSpokenProduct(it.spokenName || it.productName || "", it.productId, it.productName, it.spokenPrice, products, aliasMap, it.manualConfirmed);
      const qCheck = checkQtySanity(it.qty);
      const qtyBad = Boolean(qCheck.suspicious && !it.qtyConfirmed);
      if (qtyBad) { qtySuspiciousCount += 1; issues.push(qCheck.warning); }
      if (r.status === "matched") resolvedCount += 1;
      else if (r.status === "price_mismatch") { priceMismatchCount += 1; issues.push(r.reason); }
      else if (r.status === "ambiguous") { ambiguousCount += 1; issues.push(r.reason); }
      else { notFoundCount += 1; issues.push(r.reason); }
      if (r.status !== "matched" || qtyBad) unresolvedRows += 1;
    });
    const blocked = unresolvedRows > 0 || !list.length;
    return { allSafe: !blocked, needsConfirmation: blocked, issues, resolvedCount, ambiguousCount, notFoundCount, priceMismatchCount, qtySuspiciousCount, unresolvedRows };
  }

  const RECEIPT_STOP_WORDS = new Set([
    "pcs", "pc", "box", "pack", "pak", "isi", "set", "lusin", "lsn", "dz", "dozen",
    "kodi", "roll", "rol", "biji", "bh", "buah", "bks", "bungkus", "sch", "sachet",
    "ori", "original", "murah", "promo", "grosir", "cod", "terbaru", "termurah",
    "berkualitas", "premium", "import", "impor", "lokal", "super", "best", "seller",
    "dan", "atau", "untuk", "dengan", "di", "ke", "dari", "yang", "warna", "motif", "random",
  ]);
  const RECEIPT_SYNONYMS = {
    bolpoin: "pulpen", bolpen: "pulpen", ballpoint: "pulpen", ballpen: "pulpen", pena: "pulpen", pen: "pulpen", pens: "pulpen",
    spdl: "spidol", std: "standard", stndrd: "standard",
    htm: "hitam", ht: "hitam", blk: "hitam", black: "hitam",
    mrh: "merah", mr: "merah", red: "merah",
    br: "biru", blue: "biru", hju: "hijau", hij: "hijau", kng: "kuning", pth: "putih", wht: "putih",
    lkbn: "lakban", lkb: "lakban", tissue: "tisu", tissu: "tisu",
    plstk: "plastik", plst: "plastik",
    btr: "baterai", batre: "baterai", batrai: "baterai", battery: "baterai",
    krt: "kertas", bku: "buku",
    kcl: "kecil", sm: "kecil", small: "kecil", bsr: "besar", lg: "besar", large: "besar",
    pjg: "panjang", pdk: "pendek", mny: "minyak", myk: "minyak", grm: "gram", gr: "gram",
    lbr: "lembar", lembr: "lembar", lmp: "lampu", kbl: "kabel",
    chr: "charger", cgr: "charger", cas: "charger", krtu: "kartu",
    gntng: "gantungan", gntg: "gantungan", knc: "kunci",
    pnsl: "pensil", psl: "pensil", phps: "penghapus", pgps: "penghapus",
    pnggrs: "penggaris", pgrs: "penggaris", krk: "korek", mkn: "makan", mnm: "minum",
  };
  function canonicalReceiptTokens(raw) {
    const n = norm(raw);
    if (!n) return [];
    const seen = new Set();
    const out = [];
    n.split(" ").filter(Boolean).forEach((tok) => {
      if (RECEIPT_STOP_WORDS.has(tok)) return;
      const mapped = RECEIPT_SYNONYMS[tok] || tok;
      if (mapped.length < 2 && !/^\d+$/.test(mapped)) return;
      if (!seen.has(mapped)) { seen.add(mapped); out.push(mapped); }
    });
    return out;
  }
  function suggestSimilarProducts(receiptName, products, aliases, limit = 3) {
    const list = Array.isArray(products) ? products : [];
    const qNorm = norm(receiptName);
    if (!qNorm || !list.length || limit <= 0) return [];
    const qTokens = canonicalReceiptTokens(receiptName);
    if (!qTokens.length) return [];
    const aliasTokensById = {};
    Object.entries(aliases || {}).forEach(([phrase, pid]) => {
      const toks = canonicalReceiptTokens(phrase);
      if (!toks.length) return;
      aliasTokensById[pid] = (aliasTokensById[pid] || []).concat(toks);
    });
    const scored = [];
    list.forEach((p) => {
      if (!p || !p.id || !p.name) return;
      const pNorm = norm(p.name);
      if (!pNorm) return;
      if ((aliases && aliases[qNorm] === p.id) || pNorm === qNorm) {
        scored.push({ id: p.id, name: p.name, price: p.price || 0, stock: p.stock, score: 1 });
        return;
      }
      const pTokens = canonicalReceiptTokens(p.name);
      const extra = aliasTokensById[p.id] || [];
      const targetTokens = extra.length ? Array.from(new Set(pTokens.concat(extra))) : pTokens;
      if (!targetTokens.length) return;
      let qHits = 0;
      qTokens.forEach((qt) => {
        let best = 0;
        targetTokens.forEach((tt) => {
          if (tt === qt) best = 1;
          else if (qt.length >= 3 && tt.length >= 3 && (tt.startsWith(qt) || qt.startsWith(tt))) best = Math.max(best, 0.85);
          else if (qt.length >= 4 && tt.length >= 4 && levenshtein(qt, tt) <= 1) best = Math.max(best, 0.8);
        });
        qHits += best;
      });
      let pHits = 0;
      pTokens.forEach((pt) => {
        for (let i = 0; i < qTokens.length; i++) {
          const qt = qTokens[i];
          if (pt === qt) { pHits += 1; break; }
          if (qt.length >= 3 && pt.length >= 3 && (pt.startsWith(qt) || qt.startsWith(pt))) { pHits += 0.85; break; }
          if (qt.length >= 4 && pt.length >= 4 && levenshtein(qt, pt) <= 1) { pHits += 0.8; break; }
        }
      });
      const qCov = qHits / qTokens.length;
      const pCov = pTokens.length > 0 ? pHits / pTokens.length : 0;
      const baseScore = Math.max(qCov * 0.55 + pCov * 0.45, pCov >= 0.99 ? 0.82 : 0);
      const containsBonus = pNorm.includes(qNorm) || qNorm.includes(pNorm) ? 0.12 : 0;
      const finalScore = Math.min(0.99, Number((baseScore + containsBonus).toFixed(3)));
      if (finalScore >= 0.25 && (qHits >= 0.8 || pHits >= 0.8 || containsBonus > 0)) {
        scored.push({ id: p.id, name: p.name, price: p.price || 0, stock: p.stock, score: finalScore });
      }
    });
    return scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit);
  }

  function matchWallet(walletId, walletName, wallets) {
    const list = Array.isArray(wallets) ? wallets : [];
    if (!list.length) return null;
    if (walletId) {
      const byId = list.find((w) => w.id === walletId);
      if (byId) return byId;
    }
    const q = norm(walletName);
    if (!q) {
      return list.find((w) => w.id === "kas-aw-store" || w.linkedToStore) || list[0];
    }
    const exact = list.find((w) => norm(w.name) === q);
    if (exact) return exact;
    let best = null;
    let bestScore = 0;
    list.forEach((w) => {
      const sc = simScore(q, norm(w.name));
      if (sc > bestScore) {
        bestScore = sc;
        best = w;
      }
    });
    return bestScore >= 0.5 ? best : list.find((w) => w.id === "kas-aw-store") || list[0];
  }

  function isBossAction(action, wallets) {
    const t = action && action.type;
    if (
      t === "delete_tx" ||
      t === "adjust_wallet" ||
      t === "purchase_stock" ||
      t === "create_product" ||
      t === "update_product_price" ||
      t === "adjust_stock"
    ) {
      return true;
    }
    if (t === "add_wallet_tx") {
      const w = matchWallet(action.walletId, action.walletName, wallets);
      if (!w) return false;
      return w.id !== "kas-aw-store" && !w.linkedToStore;
    }
    if (t === "check_info") {
      const topic = action.infoTopic;
      return topic === "profit" || topic === "hpp" || topic === "wallets" || topic === "daily_recap" || topic === "purchases" || topic === "expenses" || topic === "utang";
    }
    return false;
  }

  function fmtRp(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return `${sign}Rp ${Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
  }

  function compressImageToBase64(file, maxDim = 1024, quality = 0.72) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Gagal membaca foto."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Format foto tidak didukung."));
        img.onload = () => {
          const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * ratio));
          const h = Math.max(1, Math.round(img.height * ratio));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          resolve({
            dataUrl,
            base64: dataUrl.split(",")[1] || "",
            mimeType: "image/jpeg",
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Gagal membaca suara."));
      reader.onload = () => {
        const res = String(reader.result || "");
        resolve(res.split(",")[1] || "");
      };
      reader.readAsDataURL(blob);
    });
  }

  // Friendly Animated Robot SVG
  function RobotAvatar({ state = "idle", size = 34 }) {
    const h = React.createElement;
    const isListening = state === "listening";
    const isThinking = state === "thinking";
    const isSpeaking = state === "speaking";
    const accent = isListening ? "#22C55E" : isThinking ? "#F59E0B" : isSpeaking ? "#38BDF8" : "#A7F3D0";
    return h(
      "svg",
      { width: size, height: size, viewBox: "0 0 64 64", fill: "none", "aria-hidden": true },
      isThinking
        ? h("circle", {
            cx: 32, cy: 32, r: 29, stroke: accent, strokeWidth: 2.5,
            strokeDasharray: "20 14", className: "aw-ai-spin",
            style: { transformOrigin: "32px 32px" },
          })
        : null,
      h("line", { x1: 32, y1: 11, x2: 32, y2: 19, stroke: "#F5F6F1", strokeWidth: 3, strokeLinecap: "round" }),
      h("circle", { cx: 32, cy: 9, r: 4, fill: accent }),
      h("rect", { x: 10, y: 26, width: 6, height: 14, rx: 3, fill: "#D1EAE6" }),
      h("rect", { x: 48, y: 26, width: 6, height: 14, rx: 3, fill: "#D1EAE6" }),
      h("rect", { x: 15, y: 18, width: 34, height: 30, rx: 12, fill: "#F5F6F1" }),
      h("rect", { x: 20, y: 24, width: 24, height: 16, rx: 7, fill: "#123D3B" }),
      isListening
        ? h(
            "g",
            null,
            h("rect", { x: 24, y: 28, width: 3, height: 8, rx: 1.5, fill: accent }),
            h("rect", { x: 30.5, y: 26, width: 3, height: 12, rx: 1.5, fill: accent }),
            h("rect", { x: 37, y: 28, width: 3, height: 8, rx: 1.5, fill: accent }),
          )
        : h(
            "g",
            null,
            h("ellipse", { cx: 27, cy: 32, rx: 2.6, ry: isSpeaking ? 3.2 : 2.8, fill: accent, className: "aw-ai-eye" }),
            h("ellipse", { cx: 37, cy: 32, rx: 2.6, ry: isSpeaking ? 3.2 : 2.8, fill: accent, className: "aw-ai-eye" }),
          ),
      h("path", {
        d: isSpeaking ? "M27 43 Q32 47 37 43" : "M27 43 Q32 45.5 37 43",
        stroke: "#1F5E5B",
        strokeWidth: 2.2,
        strokeLinecap: "round",
        fill: "none",
      }),
    );
  }

  function ActionLabel(type) {
    const map = {
      add_to_cart: "Masuk Keranjang",
      record_pribadi: "Ambil Pribadi",
      add_wallet_tx: "Catat Keuangan",
      adjust_wallet: "Sesuaikan Saldo",
      purchase_stock: "Belanja Stok",
      create_product: "Produk Baru",
      update_product_price: "Ubah Harga",
      adjust_stock: "Koreksi Stok",
      record_piutang: "Catat Kasbon",
      pay_piutang: "Bayar Kasbon",
      add_note: "Catatan Toko",
      check_info: "Info Toko",
      delete_tx: "Hapus Transaksi",
      learn_alias: "Kamus Alias",
    };
    return map[type] || "Aksi";
  }

  function loadStoredJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveStoredJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  // Main Floating Assistant Component
  function AWAssistantWidget(props) {
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;
    const api = props.api || {};
    const isBos = !!api.isOwnerUnlocked;

    useEffect(() => { injectAssistantStyles(); }, []);

    const [open, setOpen] = useState(false);
    const [subTab, setSubTab] = useState("chat"); // chat | log | alias | router
    const [orbState, setOrbState] = useState("idle"); // idle | listening | thinking | speaking
    const [thinkingLabel, setThinkingLabel] = useState("Memproses cepat...");
    const [online, setOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
    // "natural" (Gemini natural voice only, never ambushes with robotic voice) | "device" (browser voice) | "off" (silent)
    const [ttsMode, setTtsMode] = useState(() => {
      const saved = loadStoredJson(TTS_MODE_KEY, null);
      if (saved === "natural" || saved === "device" || saved === "off") return saved;
      const legacyMuted = loadStoredJson(MUTE_KEY, false);
      return legacyMuted ? "off" : "natural";
    });
    const [ttsNotice, setTtsNotice] = useState("");
    const [inputText, setInputText] = useState("");
    const [pendingImages, setPendingImages] = useState([]); // Array<{ id, dataUrl, base64, mimeType, name }>
    const [attachMenuOpen, setAttachMenuOpen] = useState(false);
    const [messages, setMessages] = useState([]);
    const [errorMsg, setErrorMsg] = useState("");
    const [recording, setRecording] = useState(false);
    const [voiceMode, setVoiceMode] = useState(() => {
      const saved = loadStoredJson(VOICE_MODE_KEY, null);
      if (saved === "fast" || saved === "hd") return saved;
      return hasSpeechRecognition() ? "fast" : "hd";
    });
    const [aliases, setAliases] = useState({});
    const [auditLog, setAuditLog] = useState([]);
    const [undoToast, setUndoToast] = useState(null); // { label, undoId }
    const [tgStatus, setTgStatus] = useState({ connected: false, pendingActionsCount: 0, botUsername: "" });
    const [tgPulling, setTgPulling] = useState(false);
    const [newAliasPhrase, setNewAliasPhrase] = useState("");
    const [newAliasProdId, setNewAliasProdId] = useState("");
    const [priceUpdates, setPriceUpdates] = useState({}); // draftKey -> { [idx]: bool }
    const [savingDraftKeys, setSavingDraftKeys] = useState({}); // "msgId:idx" -> true
    const [itemSearch, setItemSearch] = useState({}); // "msgId:draftIdx:rowIdx" -> search text
    const [dupScan, setDupScan] = useState(null);
    const [dupScanning, setDupScanning] = useState(false);
    const [dupCleaning, setDupCleaning] = useState(false);
    const [dupMsg, setDupMsg] = useState("");

    // Multi-Provider Failover State (synced with Pengaturan > Bot & AI)
    const [providers, setProviders] = useState(() => {
      const saved = loadStoredJson(ROUTER_STORAGE_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) return saved;
      return DEFAULT_PROVIDERS;
    });
    const [routerStrategy, setRouterStrategy] = useState(() => loadStoredJson(ROUTER_STRATEGY_KEY, "sequential") === "round_robin" ? "round_robin" : "sequential");
    const rrCursorRef = useRef(0);
    const [cooldowns, setCooldowns] = useState({});
    const [linkPickerKey, setLinkPickerKey] = useState(null);
    const [linkPickerQuery, setLinkPickerQuery] = useState("");

    const savingDraftKeysRef = useRef({});
    const mediaRecRef = useRef(null);
    const mediaChunksRef = useRef([]);
    const mediaStreamRef = useRef(null);
    const speechRecRef = useRef(null);
    const finalTranscriptRef = useRef("");
    const speechTextRef = useRef("");
    const userStoppedRecRef = useRef(false);
    const discardRecRef = useRef(false);
    const speechGenRef = useRef(0);
    const ttsAbortRef = useRef(null);
    const ttsCooldownRef = useRef(0);
    const tgMissingUntilRef = useRef(0);
    const abortRef = useRef(null);
    const audioElRef = useRef(null);
    const cameraInputRef = useRef(null);
    const galleryInputRef = useRef(null);
    const pendingImagesRef = useRef([]);
    const sendCommandRef = useRef(null);
    const scrollEndRef = useRef(null);
    const dragRef = useRef(null);
    const undoTimerRef = useRef(null);

    useEffect(() => {
      pendingImagesRef.current = pendingImages;
    }, [pendingImages]);

    const [orbPos, setOrbPos] = useState(() => {
      const saved = loadStoredJson(ORB_POS_KEY, null);
      if (saved && typeof saved.right === "number" && typeof saved.bottom === "number") return saved;
      return { right: 14, bottom: 22 };
    });

    // Online/offline listeners
    useEffect(() => {
      const onOn = () => setOnline(true);
      const onOff = () => setOnline(false);
      window.addEventListener("online", onOn);
      window.addEventListener("offline", onOff);
      return () => {
        window.removeEventListener("online", onOn);
        window.removeEventListener("offline", onOff);
      };
    }, []);

    // Load aliases & audit log from window.storage (Firebase RTDB or local mock)
    useEffect(() => {
      if (!window.storage || !window.storage.get) return;
      window.storage.get(ALIAS_STORAGE_KEY).then((r) => {
        if (r && r.value) {
          try { setAliases(JSON.parse(r.value) || {}); } catch (e) {}
        }
      }).catch(() => {});
      window.storage.get(LOG_STORAGE_KEY).then((r) => {
        if (r && r.value) {
          try {
            const arr = JSON.parse(r.value);
            if (Array.isArray(arr)) {
              let hadBloat = false;
              const slim = arr.slice(0, 60).map((it) => {
                if (it && it.undoData && it.undoData.prevProducts) {
                  hadBloat = true;
                  const { prevProducts, ...restUndo } = it.undoData;
                  return { ...it, undoData: restUndo };
                }
                return it;
              });
              setAuditLog(slim);
              if (hadBloat && window.storage && window.storage.set) {
                window.storage.set(LOG_STORAGE_KEY, JSON.stringify(slim)).catch(() => {});
              }
            }
          } catch (e) {}
        }
      }).catch(() => {});
    }, []);

    const compactAuditEntry = (entry) => {
      if (!entry || !entry.undoData || !entry.undoData.prevProducts) return entry;
      const { prevProducts, ...restUndo } = entry.undoData;
      return { ...entry, undoData: restUndo };
    };

    const persistAuditLog = useCallback((nextArr) => {
      const slim = (Array.isArray(nextArr) ? nextArr : []).slice(0, 60).map(compactAuditEntry);
      try {
        if (window.storage && window.storage.set) {
          window.storage.set(LOG_STORAGE_KEY, JSON.stringify(slim)).catch(() => {});
        }
      } catch (e) {}
    }, []);

    const runDupScan = useCallback(async () => {
      if (!api.scanAiDuplicates) return;
      setDupScanning(true);
      try {
        const res = await api.scanAiDuplicates();
        setDupScan(res);
      } catch (e) {
        setDupMsg("Gagal memindai duplikat: " + (e && e.message ? e.message : "error"));
      } finally {
        setDupScanning(false);
      }
    }, [api]);

    const runDupCleanup = useCallback(async () => {
      if (!api.cleanupAiDuplicates || !dupScan || dupCleaning) return;
      setDupCleaning(true);
      setDupMsg("");
      try {
        const res = await api.cleanupAiDuplicates(dupScan);
        setDupMsg(res && res.message ? res.message : "Pembersihan selesai.");
        if (api.notify) api.notify("Duplikat AI berhasil dirapikan!");
        // Refresh in-memory auditLog too
        if (window.storage && window.storage.get) {
          const lr = await window.storage.get(LOG_STORAGE_KEY).catch(() => null);
          if (lr && lr.value) {
            try { setAuditLog(JSON.parse(lr.value) || []); } catch (e) {}
          }
        }
        const after = await api.scanAiDuplicates();
        setDupScan(after);
      } catch (e) {
        setDupMsg("Gagal membersihkan: " + (e && e.message ? e.message : "error"));
      } finally {
        setDupCleaning(false);
      }
    }, [api, dupScan, dupCleaning]);

    useEffect(() => {
      if (open && subTab === "log" && isBos && api.scanAiDuplicates && !dupScan && !dupScanning) {
        runDupScan();
      }
    }, [open, subTab, isBos, api, dupScan, dupScanning, runDupScan]);

    useEffect(() => {
      const onOpenTab = (ev) => {
        const target = ev && ev.detail ? String(ev.detail) : "chat";
        if (target === "router") return; // Router now lives inside Pengaturan > Bot & AI
        setOpen(true);
        setSubTab(target);
      };
      const onRouterSync = () => {
        const saved = loadStoredJson(ROUTER_STORAGE_KEY, null);
        if (Array.isArray(saved) && saved.length > 0) setProviders(saved);
        const st = loadStoredJson(ROUTER_STRATEGY_KEY, "sequential");
        setRouterStrategy(st === "round_robin" ? "round_robin" : "sequential");
        if (window.storage && window.storage.get) {
          window.storage.get(ALIAS_STORAGE_KEY).then((r) => {
            if (r && r.value) { try { setAliases(JSON.parse(r.value) || {}); } catch (e) {} }
          }).catch(() => {});
          window.storage.get(LOG_STORAGE_KEY).then((r) => {
            if (r && r.value) { try { const a = JSON.parse(r.value); if (Array.isArray(a)) setAuditLog(a.slice(0, 60)); } catch (e) {} }
          }).catch(() => {});
        }
      };
      window.addEventListener("aw-ai-open-tab", onOpenTab);
      window.addEventListener("aw-router-updated", onRouterSync);
      return () => {
        window.removeEventListener("aw-ai-open-tab", onOpenTab);
        window.removeEventListener("aw-router-updated", onRouterSync);
      };
    }, []);

    const persistAliases = useCallback(async (next) => {
      setAliases(next);
      try {
        if (window.storage && window.storage.set) {
          await window.storage.set(ALIAS_STORAGE_KEY, JSON.stringify(next));
        }
      } catch (e) {}
    }, []);

    const appendLog = useCallback(async (entry) => {
      const slimEntry = compactAuditEntry(entry);
      const next = [slimEntry, ...auditLog].slice(0, 60);
      setAuditLog(next);
      persistAuditLog(next);
    }, [auditLog, persistAuditLog]);

    const markLogUndone = useCallback(async (logId) => {
      const next = auditLog.map((it) => (it.id === logId ? { ...it, undone: true } : it));
      setAuditLog(next);
      persistAuditLog(next);
    }, [auditLog, persistAuditLog]);

    const showUndoBanner = useCallback((label, logId) => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoToast({ label, logId });
      undoTimerRef.current = setTimeout(() => setUndoToast(null), 10000);
    }, []);

    // Keep scrolling to bottom of chat
    useEffect(() => {
      if (open && subTab === "chat" && scrollEndRef.current) {
        try { scrollEndRef.current.scrollIntoView({ behavior: "smooth" }); } catch (e) {}
      }
    }, [messages, open, subTab]);

    // Check Telegram status & sync store catalog softly every 15s (pause 10m if 404/static host)
    useEffect(() => {
      let alive = true;
      const syncTg = async () => {
        if (!online) return;
        if (tgMissingUntilRef.current > Date.now()) return;
        try {
          const r = await fetch("/api/telegram/status");
          if (r.status === 404) {
            tgMissingUntilRef.current = Date.now() + 10 * 60 * 1000;
            return;
          }
          if (!r.ok) return;
          const st = await r.json();
          if (!alive) return;
          setTgStatus(st);
          if (st.connected && api.getContextSnapshot) {
            const snap = api.getContextSnapshot(aliases, true);
            fetch("/api/telegram/sync-catalog", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Requested-With": "AWStore" },
              body: JSON.stringify(snap),
            }).catch(() => {});
          }
        } catch (e) {}
      };
      syncTg();
      const t = setInterval(syncTg, 15000);
      return () => { alive = false; clearInterval(t); };
    }, [online, aliases]);

    const persistProviders = useCallback((next) => {
      setProviders(next);
      try {
        window.localStorage.setItem(ROUTER_STORAGE_KEY, JSON.stringify(next));
        window.dispatchEvent(new CustomEvent("aw-router-updated"));
      } catch (e) {}
    }, []);

    // Strict cancellation token: mathematically prevents stale voice from ever starting after Stop/Mic/Close!
    const stopSpeech = useCallback(() => {
      speechGenRef.current += 1;
      if (ttsAbortRef.current) {
        try { ttsAbortRef.current.abort(); } catch (e) {}
        ttsAbortRef.current = null;
      }
      if (audioElRef.current) {
        try {
          audioElRef.current.onended = null;
          audioElRef.current.onerror = null;
          audioElRef.current.pause();
          audioElRef.current.src = "";
        } catch (e) {}
        audioElRef.current = null;
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
      setOrbState((st) => (st === "speaking" ? "idle" : st));
    }, []);

    const speakWithDeviceVoice = useCallback((text, gen) => {
      if (gen !== speechGenRef.current) return;
      if (typeof window === "undefined" || !window.speechSynthesis || !text) {
        if (gen === speechGenRef.current) setOrbState("idle");
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const clean = String(text).replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = "id-ID";
        utter.rate = 1.04;
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        const idVoices = voices.filter((v) => /id[-_]ID/i.test(v.lang) || /^id/i.test(v.lang));
        const best = idVoices.find((v) => /natural|neural|gadis|ardi|google bahasa indonesia/i.test(v.name)) || idVoices[0];
        if (best) utter.voice = best;
        utter.onend = () => {
          if (gen === speechGenRef.current) setOrbState("idle");
        };
        utter.onerror = () => {
          if (gen === speechGenRef.current) setOrbState("idle");
        };
        if (gen !== speechGenRef.current) return;
        setOrbState("speaking");
        window.speechSynthesis.speak(utter);
      } catch (e) {
        if (gen === speechGenRef.current) setOrbState("idle");
      }
    }, []);

    const speakReply = useCallback(async (text, forceMode) => {
      const mode = forceMode || ttsMode;
      if (mode === "off" || !text) return;

      // Always cancel any prior speech/fetch first so 2 voices NEVER overlap
      stopSpeech();
      const gen = speechGenRef.current;

      if (mode === "device") {
        speakWithDeviceVoice(text, gen);
        return;
      }

      // mode === "natural": ONLY use the nice Gemini voice (NEVER ambush with robotic voice!)
      if (!online) {
        setTtsNotice("Sedang offline — suara natural sementara jeda.");
        return;
      }
      const serverCooling = cooldowns["server-aw"] && cooldowns["server-aw"] > Date.now();
      if (serverCooling) {
        setTtsNotice("Server suara natural tidak terjangkau. Pilih 'Suara HP' jika ingin suara perangkat.");
        return;
      }
      if (ttsCooldownRef.current > Date.now()) {
        setTtsNotice("Kuota suara natural harian sedang penuh — balasan otomatis hening. Pilih 'Suara HP' di atas jika perlu suara.");
        return;
      }

      const ctrl = new AbortController();
      ttsAbortRef.current = ctrl;
      const timer = setTimeout(() => ctrl.abort(), 11000);
      try {
        setOrbState("speaking");
        const r = await fetch("/api/assistant/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (ttsAbortRef.current === ctrl) ttsAbortRef.current = null;
        if (gen !== speechGenRef.current) return;

        let data = {};
        try { data = await r.json(); } catch (e) {}
        if (gen !== speechGenRef.current) return;

        if (r.status === 429 || (data && data.quotaExhausted)) {
          const waitMs = Math.max(60000, ((data && data.retryAfterSec) || 1800) * 1000);
          ttsCooldownRef.current = Date.now() + waitMs;
          setTtsNotice("Kuota suara natural harian penuh — balasan otomatis hening. Klik 'Suara' di atas untuk ganti ke 'Suara HP' atau 'Hening'.");
          setOrbState("idle");
          return;
        }
        if (r.status === 404) {
          setTtsNotice("Suara natural butuh server AI Studio. Pilih 'Suara HP' untuk suara di GitHub.");
          setOrbState("idle");
          return;
        }
        if (!r.ok || !data || !data.audioBase64) {
          setOrbState("idle");
          return;
        }
        setTtsNotice("");
        const audio = new Audio(`data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`);
        audioElRef.current = audio;
        audio.onended = () => {
          if (gen === speechGenRef.current) setOrbState("idle");
        };
        audio.onerror = () => {
          if (gen === speechGenRef.current) setOrbState("idle");
        };
        await audio.play().catch(() => {
          if (gen === speechGenRef.current) setOrbState("idle");
        });
      } catch (e) {
        clearTimeout(timer);
        if (ttsAbortRef.current === ctrl) ttsAbortRef.current = null;
        if (gen === speechGenRef.current) setOrbState("idle");
      }
    }, [ttsMode, online, cooldowns, stopSpeech, speakWithDeviceVoice]);

    const cycleTtsMode = () => {
      stopSpeech();
      setTtsNotice("");
      setTtsMode((prev) => {
        const next = prev === "natural" ? "device" : prev === "device" ? "off" : "natural";
        try {
          window.localStorage.setItem(TTS_MODE_KEY, JSON.stringify(next));
          window.localStorage.setItem(MUTE_KEY, JSON.stringify(next === "off"));
        } catch (e) {}
        return next;
      });
    };

    // Undo handler for executed assistant actions
    const undoLogEntry = useCallback(async (logEntry) => {
      if (!logEntry || logEntry.undone || !logEntry.undoData) return;
      try {
        if (api.undoAssistantAction) {
          await api.undoAssistantAction(logEntry.undoData);
        }
        if (logEntry.undoData.kind === "alias" && logEntry.undoData.phrase) {
          const next = { ...aliases };
          delete next[logEntry.undoData.phrase];
          await persistAliases(next);
        }
        if (Array.isArray(logEntry.undoData.learnedAliases) && logEntry.undoData.learnedAliases.length > 0) {
          const next = { ...aliases };
          logEntry.undoData.learnedAliases.forEach((la) => {
            if (!la || !la.phrase) return;
            if (la.prevProductId) next[la.phrase] = la.prevProductId;
            else delete next[la.phrase];
          });
          await persistAliases(next);
        }
        await markLogUndone(logEntry.id);
        setUndoToast(null);
        if (api.notify) api.notify("Perintah asisten dibatalkan!");
      } catch (e) {
        setErrorMsg("Gagal membatalkan aksi: " + (e && e.message ? e.message : "error"));
      }
    }, [api, aliases, persistAliases, markLogUndone]);

    // Execute a single action against real AW Store state
    const executeAction = useCallback(async (action, opts = {}) => {
      const ctx = api.getContextSnapshot ? api.getContextSnapshot(aliases, false) : {};
      const wallets = ctx.wallets || [];
      const products = ctx.products || [];

      if (!isBos && isBossAction(action, wallets) && opts.source !== "telegram") {
        if (api.requestBosUnlock) api.requestBosUnlock();
        return { ok: false, blocked: true, message: "Perlu izin/PIN Bos dulu untuk menjalankan aksi ini." };
      }

      const logId = `ail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const baseLog = {
        id: logId,
        time: new Date().toISOString(),
        source: opts.source || "web",
        actor: isBos ? "Bos" : "Karyawan",
        type: action.type,
        summary: action.summary || ActionLabel(action.type),
        transcript: opts.transcript || "",
        undone: false,
      };

      if (action.type === "check_info") {
        const infoCard = api.answerInfoQueryCard ? await api.answerInfoQueryCard(action, isBos, aliases) : null;
        const infoText = (infoCard && infoCard.speechText)
          || (api.answerInfoQuery ? await api.answerInfoQuery(action, isBos, aliases) : "Info belum tersedia.");
        return { ok: true, message: infoText, card: infoCard };
      }

      if (action.type === "learn_alias") {
        const phrase = norm(action.spokenAlias || "");
        const prod = matchProduct(action.productName || action.spokenAlias, action.productId, products, aliases);
        if (!phrase || !prod) {
          return { ok: false, message: "Sebutkan panggilan dan nama produk aslinya dulu." };
        }
        const next = { ...aliases, [phrase]: prod.id };
        await persistAliases(next);
        const entry = { ...baseLog, summary: `Alias "${phrase}" → ${prod.name}`, undoData: { kind: "alias", phrase } };
        await appendLog(entry);
        showUndoBanner(`Alias "${phrase}" tersimpan`, logId);
        return { ok: true, logId, message: `Siap! Mulai sekarang "${phrase}" diarahkan ke ${prod.name}.` };
      }

      if (action.type === "add_to_cart") {
        const resolved = [];
        const issues = [];
        const nextAliases = { ...aliases };
        const learned = [];
        (action.items || []).forEach((it) => {
          const r = resolveSpokenProduct(it.spokenName || it.productName || "", it.productId, it.productName, it.spokenPrice, products, aliases, Boolean(it.manualConfirmed));
          const qCheck = checkQtySanity(it.qty);
          if (r.status !== "matched" || !r.best) {
            issues.push(r.reason || `${it.spokenName || "barang"} belum dipilih`);
          } else if (qCheck.suspicious && !it.qtyConfirmed) {
            issues.push(qCheck.warning);
          } else {
            resolved.push({ product: r.best, qty: Math.max(1, Math.round(Number(it.qty) || 1)) });
            if (it.rememberAlias && it.spokenName) {
              const ph = norm(it.spokenName);
              if (ph && ph !== norm(r.best.name) && nextAliases[ph] !== r.best.id) {
                nextAliases[ph] = r.best.id;
                learned.push(`"${it.spokenName}"→${r.best.name}`);
              }
            }
          }
        });
        if (issues.length > 0 || !resolved.length) {
          return { ok: false, message: issues[0] || "Pilih produk yang benar dulu sebelum masuk keranjang." };
        }
        if (learned.length) await persistAliases(nextAliases);
        const undoData = await api.executeAssistantAction({ type: "add_to_cart", items: resolved });
        const summary = resolved.map((x) => `${x.product.name} x${x.qty}`).join(", ");
        await appendLog({ ...baseLog, summary: `Keranjang: ${summary}`, undoData });
        showUndoBanner(`Masuk keranjang: ${summary}`, logId);
        const aliasTxt = learned.length ? ` · Alias diingat: ${learned.join(", ")}` : "";
        return { ok: true, logId, message: `Masuk keranjang: ${summary}.${aliasTxt}` };
      }

      if (action.type === "record_pribadi") {
        const resolved = [];
        const issues = [];
        const nextAliases = { ...aliases };
        const learned = [];
        (action.items || []).forEach((it) => {
          const r = resolveSpokenProduct(it.spokenName || it.productName || "", it.productId, it.productName, it.spokenPrice, products, aliases, Boolean(it.manualConfirmed));
          const qCheck = checkQtySanity(it.qty);
          if (r.status !== "matched" || !r.best) {
            issues.push(r.reason || `${it.spokenName || "barang"} belum cocok`);
          } else if (qCheck.suspicious && !it.qtyConfirmed) {
            issues.push(qCheck.warning);
          } else {
            resolved.push({ product: r.best, qty: Math.max(1, Math.round(Number(it.qty) || 1)) });
            if (it.rememberAlias && it.spokenName) {
              const ph = norm(it.spokenName);
              if (ph && ph !== norm(r.best.name) && nextAliases[ph] !== r.best.id) {
                nextAliases[ph] = r.best.id;
                learned.push(`"${it.spokenName}"→${r.best.name}`);
              }
            }
          }
        });
        if (issues.length > 0 || !resolved.length) {
          return { ok: false, message: `Belum bisa disimpan: ${issues[0] || "pilih produk yang sesuai dulu."}` };
        }
        if (learned.length) await persistAliases(nextAliases);
        const undoData = await api.executeAssistantAction({
          type: "record_pribadi",
          penerima: action.penerima || "Diambil Adik / Keluarga",
          keterangan: action.note || opts.transcript || "",
          items: resolved,
        });
        const totalSell = resolved.reduce((s, x) => s + (Number(x.product.price) || 0) * x.qty, 0);
        const summary = `${action.penerima || "Pribadi"}: ${resolved.map((x) => `${x.product.name} x${x.qty}`).join(", ")}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(`Tercatat pribadi (${action.penerima || "Keluarga"})`, logId);
        const aliasTxt = learned.length ? ` · Alias diingat: ${learned.join(", ")}` : "";
        return { ok: true, logId, message: `Pengambilan pribadi tersimpan: ${summary} (${fmtRp(totalSell)}).${aliasTxt}` };
      }

      if (action.type === "add_wallet_tx") {
        const w = matchWallet(action.walletId, action.walletName, wallets);
        const toW = action.kind === "transfer" ? matchWallet(action.toWalletId, action.toWalletName, wallets) : null;
        const amount = Math.round(Number(action.amount) || 0);
        if (!w || amount <= 0) {
          return { ok: false, message: "Dompet atau nominal belum valid." };
        }
        const pocket = action.pocket === "saldo" ? "saldo" : "tunai";
        const toPocket = action.kind === "transfer"
          ? (action.toPocket === "saldo" ? "saldo" : (action.toPocket === "tunai" ? "tunai" : (pocket === "saldo" ? "tunai" : "saldo")))
          : undefined;
        const undoData = await api.executeAssistantAction({
          type: "add_wallet_tx",
          kind: action.kind || "keluar",
          pocket,
          toPocket,
          wallet: w,
          toWallet: toW,
          amount,
          category: action.category || (action.kind === "masuk" ? "Pemasukan Lainnya" : "Pengeluaran Toko"),
          note: action.note || opts.transcript || "",
        });
        const summary = `${action.kind === "masuk" ? "Masuk" : action.kind === "transfer" ? "Pindah" : "Keluar"} ${fmtRp(amount)} (${w.name})`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary} berhasil disimpan.` };
      }

      if (action.type === "adjust_wallet") {
        const w = matchWallet(action.walletId, action.walletName, wallets);
        if (!w) return { ok: false, message: "Dompet belum ditemukan." };
        const undoData = await api.executeAssistantAction({
          type: "adjust_wallet",
          wallet: w,
          targetCash: action.targetCash !== undefined ? Math.round(Number(action.targetCash)) : null,
          targetDigital: action.targetDigital !== undefined ? Math.round(Number(action.targetDigital)) : null,
          note: action.note || [action.cashBreakdown, action.digitalBreakdown].filter(Boolean).join(" | "),
        });
        const summary = `Sesuaikan ${w.name}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `Saldo ${w.name} berhasil disesuaikan.` };
      }

      if (action.type === "purchase_stock") {
        const normItems = normalizePurchaseDraftItems(action.items);
        const alloc = allocateBatchHppClient(normItems, action.totalCost);
        const learnedAliases = [];
        const nextAliasMap = { ...aliases };
        const resolved = normItems.map((it, i) => {
          const a = alloc.rows[i] || { totalPcs: it.totalPcs, hppPerPcs: 0, allocatedTotal: it.lineSubtotal };
          const p = it.forceNew ? null : matchProduct(it.productName || it.spokenName, it.productId, products, aliases);
          const sellPrice = Math.max(0, Math.round(Number(it.suggestedPrice) || 0));
          const rawPhrase = norm(it.rawReceiptName || "");
          if (p && !it.forceNew && rawPhrase.length >= 2 && rawPhrase !== norm(p.name) && nextAliasMap[rawPhrase] !== p.id) {
            learnedAliases.push({ phrase: rawPhrase, prevProductId: nextAliasMap[rawPhrase] || null, productId: p.id });
            nextAliasMap[rawPhrase] = p.id;
          }
          return {
            product: p,
            spokenName: String(it.productName || it.spokenName || "Barang Baru").trim(),
            productName: String(it.productName || it.spokenName || "Barang Baru").trim(),
            qty: a.totalPcs,
            unitCost: a.hppPerPcs,
            lineAllocated: a.allocatedTotal,
            updateSellPrice: Boolean(sellPrice > 0 || (opts.updateSellPriceMap && it.idx !== undefined && opts.updateSellPriceMap[it.idx])),
            suggestedPrice: sellPrice > 0 ? sellPrice : null,
            shopName: String(it.shopName || "").trim(),
            category: it.category || "Umum",
          };
        });
        const effSumber = inferPurchaseSumber(action, opts.transcript);
        const undoData = await api.executeAssistantAction({
          type: "purchase_stock",
          supplierName: action.supplierName || "",
          sumber: effSumber,
          items: resolved,
          totalCost: alloc.effectiveTotal,
        });
        if (learnedAliases.length > 0) {
          await persistAliases(nextAliasMap);
          if (undoData && typeof undoData === "object") {
            undoData.learnedAliases = learnedAliases;
          }
        }
        const cNew = (undoData && undoData.createdCount) || resolved.filter((r) => !r.product).length;
        const cUpd = (undoData && undoData.updatedCount) || resolved.filter((r) => r.product).length;
        const parts = [];
        if (cNew > 0) parts.push(`${cNew} produk baru`);
        if (cUpd > 0) parts.push(`${cUpd} stok ditambah`);
        const aliasInfo = learnedAliases.length > 0 ? ` · ${learnedAliases.length} alias diingat` : "";
        const summary = `Belanja ${parts.join(", ") || `${resolved.length} item`}${action.supplierName ? ` (${action.supplierName})` : ""} · ${purchaseSumberLabel(effSumber)}`;
        await appendLog({ ...baseLog, summary: summary + aliasInfo, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary}${aliasInfo} • Total ${fmtRp(alloc.effectiveTotal)} tersimpan!` };
      }

      if (action.type === "create_product" || action.type === "update_product_price") {
        const cleanQty = Math.max(0, Math.round(Number(action.stock) || 0));
        const cleanTotalBuy = Math.max(0, Math.round(Number(action.totalCost) || 0));
        const cleanHpp = cleanTotalBuy > 0 && cleanQty > 0
          ? Math.round(cleanTotalBuy / cleanQty)
          : Math.max(0, Math.round(Number(action.hpp) || 0));
        const undoData = await api.executeAssistantAction({
          ...action,
          productName: String(action.productName || action.summary || "Produk Baru").trim(),
          hpp: cleanHpp,
          price: Math.max(0, Math.round(Number(action.price) || 0)),
          stock: cleanQty,
          product: action.type === "update_product_price"
            ? matchProduct(action.productName || action.spokenAlias, action.productId, products, aliases)
            : null,
        });
        const label = action.type === "create_product"
          ? `Produk baru ${String(action.productName || "").trim()} (${cleanQty} pcs, HPP ${fmtRp(cleanHpp)})`
          : (action.summary || "Produk diperbarui");
        await appendLog({ ...baseLog, summary: label, undoData });
        showUndoBanner(label, logId);
        return { ok: true, logId, message: `${label} tersimpan.` };
      }

      if (action.type === "add_note") {
        const undoData = await api.executeAssistantAction({
          type: "add_note",
          area: action.area || "Umum",
          text: action.note || action.summary || opts.transcript || "",
        });
        await appendLog({ ...baseLog, undoData });
        showUndoBanner("Catatan tersimpan", logId);
        return { ok: true, logId, message: "Catatan berhasil disimpan." };
      }

      if (action.type === "record_piutang") {
        const customerName = String(action.customerName || action.penerima || "").trim();
        if (!customerName) return { ok: false, message: "Sebutkan nama pelanggan yang kasbon dulu." };
        const items = (action.items || []).map((it) => ({
          product: matchProduct(it.productName || it.spokenName, it.productId, products, aliases),
          qty: Math.max(1, Math.round(Number(it.qty) || 1)),
        })).filter((x) => x.product);
        const undoData = await api.executeAssistantAction({
          type: "record_piutang",
          customerName,
          amount: Math.max(0, Math.round(Number(action.amount) || 0)),
          items,
          note: action.note || "",
        });
        const total = (undoData && undoData.total) || Number(action.amount) || 0;
        const summary = `Kasbon ${undoData.customerName || customerName} ${fmtRp(total)}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary} tersimpan!` };
      }

      if (action.type === "pay_piutang") {
        const customerName = String(action.customerName || action.penerima || "").trim();
        if (!customerName) return { ok: false, message: "Sebutkan nama pelanggan yang membayar kasbon." };
        const undoData = await api.executeAssistantAction({
          type: "pay_piutang",
          customerName,
          amount: Math.max(0, Math.round(Number(action.amount) || 0)),
          paymentMethod: action.paymentMethod || (action.pocket === "saldo" ? "transfer" : "tunai"),
        });
        const paid = (undoData && undoData.totalBayar) || Number(action.amount) || 0;
        const rem = undoData && undoData.remainingAfter !== undefined ? undoData.remainingAfter : null;
        const summary = `Bayar kasbon ${undoData.customerName || customerName} ${fmtRp(paid)}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary}${rem === 0 ? " (LUNAS)" : rem !== null ? ` · sisa ${fmtRp(rem)}` : ""}!` };
      }

      if (action.type === "adjust_stock") {
        const stMatch = resolveSpokenProduct(action.productQuery || action.productName || "", action.productId, action.productName, 0, products, aliases, Boolean(action.manualConfirmed));
        const prod = stMatch.status === "matched" ? stMatch.best : null;
        if (!prod) return { ok: false, message: stMatch.reason || `Produk "${action.productName || ""}" belum pasti — pilih dari daftar dulu.` };
        const hasTarget = action.targetStock !== undefined && action.targetStock !== null && action.targetStock !== "" && Number(action.targetStock) >= 0 && !(Number(action.targetStock) === 0 && Number(action.stockDelta) !== 0);
        const noteTxt = action.note || action.summary || "Stok opname lewat AI";
        const autoLoss = /\b(rusak|pecah|bocor|busuk|basi|hilang|kedaluwarsa|kadaluarsa|expired|exp|sobek|hancur|tumpah|susut|cacat)\b/i.test(noteTxt);
        const isLossFlag = action.isLoss === true ? true : action.isLoss === false ? false : autoLoss;
        const undoData = await api.executeAssistantAction({
          type: "adjust_stock",
          product: prod,
          targetStock: hasTarget ? Math.round(Number(action.targetStock)) : null,
          stockDelta: hasTarget ? null : Math.round(Number(action.stockDelta) || 0),
          note: noteTxt,
          isLoss: isLossFlag,
        });
        const lossTxt = undoData && undoData.isLoss && undoData.hppLoss > 0 ? ` (Susut ${fmtRp(undoData.hppLoss)})` : "";
        const summary = `Stok ${prod.name}: ${undoData.prevStock} → ${undoData.nextStock} pcs${lossTxt}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary} tersimpan!` };
      }

      if (action.type === "delete_tx") {
        const res = await api.executeAssistantAction({
          type: "delete_tx",
          targetDescription: action.targetDescription || action.summary || "",
        });
        return { ok: true, message: res && res.message ? res.message : "Buka Riwayat Transaksi untuk memilih & menghapus transaksi dengan PIN Bos." };
      }

      return { ok: false, message: "Aksi belum didukung." };
    }, [api, aliases, isBos, persistAliases, appendLog, showUndoBanner]);

    // Cancel in-flight assistant request immediately
    const cancelPendingCommand = useCallback(() => {
      if (abortRef.current) {
        try { abortRef.current.abort(); } catch (e) {}
        abortRef.current = null;
      }
      setOrbState("idle");
      setThinkingLabel("Memproses cepat...");
    }, []);

    // Call a single provider (Server AW Store or external OpenAI-compatible 9Router/OpenRouter/Groq)
    const callSingleProvider = async (prov, payload, signal) => {
      const startedAt = Date.now();
      if (prov.type === "server") {
        const imgs = Array.isArray(payload.images) ? payload.images : [];
        const resp = await fetch("/api/assistant/command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: payload.text || "",
            audioBase64: payload.audioBase64 || undefined,
            audioMimeType: payload.audioMimeType || undefined,
            images: imgs.map((im) => ({ base64: im.base64, mimeType: im.mimeType })),
            history: payload.history,
            context: payload.ctx,
          }),
          signal,
        });
        let data = {};
        try { data = await resp.json(); } catch (e) {}
        if (!resp.ok) {
          const err = new Error((data && data.error) || `HTTP ${resp.status}`);
          err.status = resp.status;
          throw err;
        }
        return {
          ...data,
          provider: data.provider || prov.name || "Server Gemini",
          latencyMs: data.latencyMs || (Date.now() - startedAt),
        };
      }

      // External OpenAI-compatible endpoint (OpenRouter, Groq, 9Router, Custom)
      const base = String(prov.baseUrl || "").trim().replace(/\/+$/, "");
      if (!base) {
        const err = new Error("URL endpoint provider belum diisi.");
        err.status = 400;
        throw err;
      }
      const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
      const headers = { "Content-Type": "application/json" };
      if (prov.apiKey) headers.Authorization = `Bearer ${prov.apiKey}`;
      if (/openrouter\.ai/i.test(url)) {
        headers["HTTP-Referer"] = window.location.origin || "https://awstore.local";
        headers["X-Title"] = "AW Store Kasir";
      }

      const imgs = Array.isArray(payload.images) ? payload.images : [];
      const sysPrompt = buildCompactClientSysPrompt(payload.ctx);
      const userText = [
        payload.history && payload.history.length
          ? "Konteks:\n" + payload.history.map((m) => `${m.role === "user" ? "U" : "A"}: ${m.text}`).join("\n")
          : "",
        payload.text ? `Perintah: ${payload.text}` : imgs.length ? "Baca foto/gambar terlampir." : "",
      ].filter(Boolean).join("\n\n");

      const userContent = imgs.length > 0
        ? [
            { type: "text", text: userText || "Baca foto/gambar terlampir." },
            ...imgs.map((im) => ({
              type: "image_url",
              image_url: { url: `data:${im.mimeType || "image/jpeg"};base64,${im.base64}` },
            })),
          ]
        : userText;

      const body = {
        model: String(prov.model || "auto").trim(),
        messages: [
          { role: "system", content: sysPrompt },
          { role: "user", content: userContent },
        ],
        temperature: 0.1,
      };
      if (!/9router|localhost/i.test(url)) {
        body.response_format = { type: "json_object" };
      }

      const resp = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
      let data = {};
      try { data = await resp.json(); } catch (e) {}
      if (!resp.ok) {
        const msg = (data && data.error && (data.error.message || data.error)) || `HTTP ${resp.status}`;
        const err = new Error(String(msg));
        err.status = resp.status;
        throw err;
      }
      const rawContent = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "";
      const parsed = extractJsonObj(rawContent);
      return {
        transcript: String(parsed.transcript || payload.text || ""),
        replyText: String(parsed.replyText || rawContent.slice(0, 260) || "Siap, sudah diproses."),
        clarifyQuestion: String(parsed.clarifyQuestion || ""),
        needsOwnerPin: Boolean(parsed.needsOwnerPin),
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
        provider: prov.name || prov.model || "Router",
        latencyMs: Date.now() - startedAt,
      };
    };

    // Send command through 9Router-style ordered provider failover chain
    const sendCommand = useCallback(async ({ text, audioBase64, audioMimeType, imagesList }) => {
      if (!online) {
        setErrorMsg("Internet sedang putus. Asisten butuh koneksi sebentar — kasir manual tetap bisa dipakai normal.");
        return;
      }
      stopSpeech();
      setAttachMenuOpen(false);
      setErrorMsg("");
      const imgs = Array.isArray(imagesList) ? imagesList.filter(Boolean).slice(0, 4) : [];
      const userBubble = {
        id: `u_${Date.now()}`,
        role: "user",
        text: text || (audioBase64 ? "Perintah suara..." : imgs.length > 1 ? `${imgs.length} gambar dilampirkan` : "Gambar dilampirkan"),
        hasAudio: Boolean(audioBase64),
        imageUrls: imgs.map((im) => im.dataUrl),
      };
      setMessages((prev) => [...prev, userBubble]);
      setInputText("");
      setPendingImages([]);
      setOrbState("thinking");

      const ctx = api.getContextSnapshot ? api.getContextSnapshot(aliases, false) : {};
      const history = messages.slice(-6).map((m) => {
        let histText = m.text || "";
        if (m.role === "assistant" && Array.isArray(m.drafts) && m.drafts.length > 0) {
          const draftNotes = m.drafts.map((d) => {
            if (d.type === "purchase_stock" && Array.isArray(d.items)) {
              const itemsDesc = d.items.map((it) => `${it.productName || it.spokenName} (${it.totalPcs || it.qty || 1} pcs, sub Rp${it.lineSubtotal || 0}${it.suggestedPrice ? `, jual Rp${it.suggestedPrice}` : ""})`).join("; ");
              return `[Draft Belanja Stok (${d.status}) supplier=${d.supplierName || "-"} totalCost=Rp${d.totalCost || 0} items: ${itemsDesc}]`;
            }
            const itemNames = Array.isArray(d.items)
              ? d.items.map((it) => `${it.productName || it.spokenName || "barang"}${it.productId ? ` [id:${it.productId}]` : ""} x${it.qty || 1}`).join(", ")
              : "";
            return `[Draft ${ActionLabel(d.type)} (${d.status}): ${d.summary || ""}${itemNames ? ` — item: ${itemNames}` : ""}${d.amount ? ` — ${fmtRp(d.amount)}` : ""}${d.productName ? ` — nama:${d.productName}, hpp:${d.hpp || 0}, stok:${d.stock || 0}, jual:${d.price || 0}` : ""}]`;
          }).join(" ");
          histText = `${histText} ${draftNotes}`.trim();
        }
        return { role: m.role, text: histText.slice(0, 900) };
      });
      const payload = {
        text: text || "",
        audioBase64: audioBase64 || undefined,
        audioMimeType: audioMimeType || undefined,
        images: imgs,
        history,
        ctx,
      };

      let chain = orderProviders(providers, cooldowns, routerStrategy, rrCursorRef.current);
      if (routerStrategy === "round_robin") rrCursorRef.current += 1;
      if (audioBase64) {
        // Only server endpoint supports direct raw WebM/Ogg audio transcription
        const serverOnly = chain.filter((p) => p.type === "server");
        if (serverOnly.length) chain = serverOnly;
      }
      if (!chain.length) {
        setOrbState("idle");
        setErrorMsg("Belum ada provider AI aktif. Aktifkan minimal 1 provider di Pengaturan → Bot & AI.");
        return;
      }

      const masterCtrl = new AbortController();
      abortRef.current = masterCtrl;
      let data = null;
      let lastErr = null;

      try {
        for (let idx = 0; idx < chain.length; idx++) {
          if (masterCtrl.signal.aborted) return;
          const prov = chain[idx];
          setThinkingLabel(idx === 0 ? `Memproses (${prov.name.split(" ")[0]})...` : `Pindah otomatis ke ${prov.name}...`);

          const perCtrl = new AbortController();
          const timeoutMs = audioBase64 || imgs.length > 0 ? 22000 : 14000;
          const onMasterAbort = () => perCtrl.abort();
          masterCtrl.signal.addEventListener("abort", onMasterAbort, { once: true });
          const timer = setTimeout(() => perCtrl.abort(), timeoutMs);

          try {
            data = await callSingleProvider(prov, payload, perCtrl.signal);
            clearTimeout(timer);
            masterCtrl.signal.removeEventListener("abort", onMasterAbort);
            if (cooldowns[prov.id]) {
              setCooldowns((prev) => {
                const next = { ...prev };
                delete next[prov.id];
                return next;
              });
            }
            break;
          } catch (err) {
            clearTimeout(timer);
            masterCtrl.signal.removeEventListener("abort", onMasterAbort);
            if (masterCtrl.signal.aborted) return;
            lastErr = err;
            const status = Number(err && err.status) || 0;
            const isTimeout = err && err.name === "AbortError";
            if (status === 404 || status === 429 || shouldFailoverStatus(status) || isTimeout || idx < chain.length - 1) {
              const cd = isTimeout ? 20000 : computeCooldownMs(status || 503);
              setCooldowns((prev) => ({ ...prev, [prov.id]: Date.now() + cd }));
              if (idx < chain.length - 1) continue;
            }
          }
        }

        if (!data) {
          throw new Error(
            (lastErr && lastErr.name === "AbortError")
              ? "Respons AI terlalu lama (>12 detik). Coba ulangi atau tambah cadangan di Pengaturan → Bot & AI."
              : (lastErr && lastErr.message) || "Gagal menghubungi semua provider AI.",
          );
        }

        if (data.transcript) {
          setMessages((prev) =>
            prev.map((m) => (m.id === userBubble.id ? { ...m, text: data.transcript } : m)),
          );
        }

        const msgId = `a_${Date.now()}`;
        const rawActions = Array.isArray(data.actions) ? data.actions : [];
        const drafts = [];
        const autoResults = [];

        for (let i = 0; i < rawActions.length; i++) {
          const act = rawActions[i];
          if (act.type === "check_info" || act.type === "learn_alias") {
            const execRes = await executeAction(act, { transcript: data.transcript, source: "web" });
            autoResults.push({ ...act, ...execRes });
          } else if (act.type === "add_to_cart") {
            const safety = evaluateActionItemsSafety(act.items || [], ctx.products || [], aliases);
            if (safety.allSafe) {
              const execRes = await executeAction(act, { transcript: data.transcript, source: "web" });
              autoResults.push({ ...act, ...execRes });
            } else {
              // Pause unsafe/ambiguous/not-found/price-mismatch cart adds for 1-tap user confirmation!
              drafts.push({
                ...act,
                items: (act.items || []).map((it) => ({ ...it, spokenName: it.spokenName || it.productName || "", qty: Math.max(1, Math.round(Number(it.qty) || 1)) })),
                idx: i,
                status: "pending",
                locked: false,
                needsConfirmReason: safety.issues[0] || "Cek produk dulu sebelum masuk keranjang.",
              });
            }
          } else {
            const normalizedDraft = act.type === "purchase_stock"
              ? {
                  ...act,
                  sumber: inferPurchaseSumber(act, [data.transcript, text].filter(Boolean).join(" ")),
                  items: normalizePurchaseDraftItems(act.items),
                  totalCost: Math.max(0, Math.round(Number(act.totalCost) || 0)),
                }
              : act.type === "add_wallet_tx"
                ? {
                    ...act,
                    pocket: act.pocket === "saldo" ? "saldo" : "tunai",
                    toPocket: act.kind === "transfer"
                      ? (act.toPocket === "saldo" ? "saldo" : (act.toPocket === "tunai" ? "tunai" : (act.pocket === "saldo" ? "tunai" : "saldo")))
                      : undefined,
                  }
              : act.type === "record_pribadi"
                ? {
                    ...act,
                    items: (act.items || []).map((it) => ({ ...it, spokenName: it.spokenName || it.productName || "", qty: Math.max(1, Math.round(Number(it.qty) || 1)) })),
                  }
                : act.type === "create_product"
                  ? {
                      ...act,
                      productName: String(act.productName || act.summary || "").replace(/^(buat(lah|kan)?|membuat|tambah(kan)?)\s+(produk|barang)\s+/i, "").trim(),
                      stock: Math.max(1, Math.round(Number(act.stock) || 1)),
                      hpp: Math.max(0, Math.round(Number(act.hpp) || 0)),
                      price: Math.max(0, Math.round(Number(act.price) || 0)),
                      totalCost: Math.max(0, Math.round(Number(act.totalCost) || (Number(act.hpp) || 0) * Math.max(1, Math.round(Number(act.stock) || 1)))),
                    }
                  : act;
            drafts.push({
              ...normalizedDraft,
              idx: i,
              status: "pending",
              locked: !isBos && isBossAction(act, ctx.wallets || []),
            });
          }
        }

        let finalReply = data.replyText || "Siap!";
        const hasPausedCart = drafts.some((d) => d.type === "add_to_cart");
        const infoItems = autoResults.filter((r) => r.type === "check_info" && r.ok);
        const blockedItems = autoResults.filter((r) => r.blocked);
        const infoCards = infoItems.map((r) => r.card).filter(Boolean);
        const infoReplies = infoItems.map((r) => r.message).filter(Boolean);
        if (infoReplies.length) finalReply = infoReplies.join("\n");
        else if (blockedItems.length) finalReply = blockedItems[0].message || "Perlu izin/PIN Bos dulu untuk melihat data ini.";
        else if (hasPausedCart) finalReply = "Tunggu sebentar — ada barang yang belum pasti atau beda harga. Pilih produk yang benar dulu di bawah supaya harga tidak salah.";

        const assistantBubble = {
          id: msgId,
          role: "assistant",
          text: finalReply,
          infoCards,
          clarifyQuestion: data.clarifyQuestion || "",
          needsOwnerPin: Boolean(data.needsOwnerPin) || drafts.some((d) => d.locked) || blockedItems.length > 0,
          autoResults,
          drafts,
          transcript: data.transcript || "",
          metaProvider: data.provider || "",
          metaLatencyMs: Number(data.latencyMs) || 0,
        };
        setMessages((prev) => [...prev, assistantBubble]);
        setOrbState("idle");
        speakReply(finalReply);
      } catch (err) {
        setOrbState("idle");
        setErrorMsg(err && err.message ? err.message : "Terjadi kendala saat memproses.");
      } finally {
        if (abortRef.current === masterCtrl) abortRef.current = null;
      }
    }, [online, api, aliases, messages, providers, cooldowns, executeAction, isBos, speakReply]);

    // Confirm a single draft card (strict synchronous lock prevents double-tap duplicates!)
    const confirmDraft = async (msgId, draftIdx) => {
      const lockKey = `${msgId}:${draftIdx}`;
      if (savingDraftKeysRef.current[lockKey]) return;
      const targetMsg = messages.find((m) => m.id === msgId);
      if (!targetMsg) return;
      const draft = (targetMsg.drafts || []).find((d) => d.idx === draftIdx);
      if (!draft || draft.status !== "pending") return;

      savingDraftKeysRef.current[lockKey] = true;
      setSavingDraftKeys((prev) => ({ ...prev, [lockKey]: true }));
      try {
        const res = await executeAction(draft, {
          transcript: targetMsg.transcript,
          source: "web",
          updateSellPriceMap: priceUpdates[msgId] || {},
        });
        if (res.blocked) {
          setErrorMsg(res.message);
          return;
        }
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== msgId) return m;
            return {
              ...m,
              drafts: m.drafts.map((d) =>
                d.idx === draftIdx
                  ? { ...d, status: res.ok ? "saved" : "pending", resultMsg: res.message, logId: res.logId }
                  : d,
              ),
            };
          }),
        );
        if (!res.ok) setErrorMsg(res.message);
      } catch (e) {
        setErrorMsg("Gagal menyimpan: " + (e && e.message ? e.message : "coba lagi sebentar."));
      } finally {
        delete savingDraftKeysRef.current[lockKey];
        setSavingDraftKeys((prev) => {
          const next = { ...prev };
          delete next[lockKey];
          return next;
        });
      }
    };

    const confirmAllDrafts = async (msgId) => {
      const targetMsg = messages.find((m) => m.id === msgId);
      if (!targetMsg) return;
      for (const d of targetMsg.drafts || []) {
        if (d.status === "pending" && !d.locked) {
          await confirmDraft(msgId, d.idx);
        }
      }
    };

    const patchDraft = (msgId, draftIdx, updater) => {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId) return m;
          return {
            ...m,
            drafts: (m.drafts || []).map((d) => (d.idx === draftIdx ? updater(d) : d)),
          };
        }),
      );
    };

    const cancelDraft = (msgId, draftIdx) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, drafts: m.drafts.map((d) => (d.idx === draftIdx ? { ...d, status: "cancelled" } : d)) }
            : m,
        ),
      );
    };

    // Pull approved actions from Telegram inbox
    const pullTelegramInbox = async () => {
      setTgPulling(true);
      setErrorMsg("");
      try {
        const r = await fetch("/api/telegram/inbox");
        const data = await r.json();
        const items = Array.isArray(data.items) ? data.items : [];
        if (!items.length) {
          if (api.notify) api.notify("Belum ada perintah baru dari Telegram.");
          return;
        }
        const ackIds = [];
        for (const it of items) {
          for (const act of it.actions || []) {
            await executeAction(act, { transcript: it.sourceText, source: "telegram" });
          }
          ackIds.push(it.id);
        }
        await fetch("/api/telegram/ack", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "AWStore" },
          body: JSON.stringify({ ids: ackIds }),
        });
        setTgStatus((s) => ({ ...s, pendingActionsCount: 0 }));
        if (api.notify) api.notify(`${ackIds.length} perintah Telegram berhasil disinkronkan!`);
      } catch (e) {
        setErrorMsg("Gagal menarik antrean Telegram.");
      } finally {
        setTgPulling(false);
      }
    };

    useEffect(() => {
      sendCommandRef.current = sendCommand;
    }, [sendCommand]);

    // Claude-style Continuous Voice Input: click once -> speak as long as you want -> tap Kirim or Batal (NO confusing timer!)
    const finishRecording = useCallback((shouldDiscard) => {
      userStoppedRecRef.current = true;
      discardRecRef.current = Boolean(shouldDiscard);
      const srec = speechRecRef.current;
      if (srec) {
        try { srec.stop(); } catch (e) {}
        if (shouldDiscard) {
          speechRecRef.current = null;
          speechTextRef.current = "";
          finalTranscriptRef.current = "";
          setInputText("");
          setRecording(false);
          setOrbState("idle");
        }
        return;
      }
      const rec = mediaRecRef.current;
      if (rec && rec.state !== "inactive") {
        try { rec.stop(); } catch (e) {}
      } else {
        setRecording(false);
        setOrbState("idle");
      }
    }, []);

    const toggleVoiceMode = () => {
      setVoiceMode((prev) => {
        const next = prev === "fast" ? "hd" : "fast";
        try { window.localStorage.setItem(VOICE_MODE_KEY, JSON.stringify(next)); } catch (e) {}
        return next;
      });
    };

    const startRecording = async () => {
      if (!online) {
        setErrorMsg("Internet sedang putus — mikrofon AI butuh koneksi.");
        return;
      }
      stopSpeech();
      setAttachMenuOpen(false);
      setErrorMsg("");
      userStoppedRecRef.current = false;
      discardRecRef.current = false;

      // Mode Cepat: continuous Indonesian SpeechRecognition (like Claude voice — pause freely, send when YOU tap Kirim!)
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (voiceMode === "fast" && SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.lang = "id-ID";
          rec.interimResults = true;
          rec.continuous = true;
          rec.maxAlternatives = 1;
          finalTranscriptRef.current = inputText.trim() ? inputText.trim() + " " : "";
          speechTextRef.current = finalTranscriptRef.current.trim();
          speechRecRef.current = rec;

          rec.onresult = (ev) => {
            if (discardRecRef.current) return;
            let interim = "";
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const seg = ev.results[i][0].transcript;
              if (ev.results[i].isFinal) {
                finalTranscriptRef.current = (finalTranscriptRef.current + seg + " ").replace(/\s+/g, " ");
              } else {
                interim += seg;
              }
            }
            const combined = (finalTranscriptRef.current + interim).replace(/\s+/g, " ").trim();
            speechTextRef.current = combined;
            setInputText(combined);
          };
          rec.onerror = (ev) => {
            if (ev.error === "aborted" || discardRecRef.current) return;
            if (ev.error === "not-allowed") {
              userStoppedRecRef.current = true;
              setErrorMsg("Izin mikrofon ditolak di browser ini.");
              speechRecRef.current = null;
              setRecording(false);
              setOrbState("idle");
            } else if (ev.error === "no-speech") {
              // Ignore silent pauses while user is still thinking!
            } else {
              userStoppedRecRef.current = true;
              setErrorMsg("Gagal menangkap suara. Coba ganti mode ke HD atau ketik.");
              speechRecRef.current = null;
              setRecording(false);
              setOrbState("idle");
            }
          };
          rec.onend = () => {
            if (discardRecRef.current) {
              speechRecRef.current = null;
              setRecording(false);
              setOrbState("idle");
              return;
            }
            // Android Chrome sometimes auto-ends continuous recognition on long pauses — resume seamlessly until user taps Kirim/Batal!
            if (!userStoppedRecRef.current && speechRecRef.current === rec) {
              try {
                rec.start();
                return;
              } catch (e) {}
            }
            speechRecRef.current = null;
            setRecording(false);
            const finalText = (speechTextRef.current || "").trim();
            speechTextRef.current = "";
            finalTranscriptRef.current = "";
            if (finalText && sendCommandRef.current) {
              sendCommandRef.current({ text: finalText, imagesList: pendingImagesRef.current });
            } else {
              setOrbState("idle");
            }
          };
          setRecording(true);
          setOrbState("listening");
          rec.start();
          return;
        } catch (e) {
          // Fallback to HD MediaRecorder below
        }
      }

      // Mode Audio HD: MediaRecorder -> server gemini-3.5-transcribe + gemini-3.5-flash-lite
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErrorMsg("Browser ini belum mendukung rekaman suara. Bisa pakai ketik atau keyboard suara HP.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        mediaChunksRef.current = [];
        const preferredMime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find(
          (m) => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m),
        ) || "";
        const rec = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
        mediaRecRef.current = rec;
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) mediaChunksRef.current.push(e.data);
        };
        rec.onstop = async () => {
          const tracks = mediaStreamRef.current ? mediaStreamRef.current.getTracks() : [];
          tracks.forEach((t) => { try { t.stop(); } catch (e) {} });
          setRecording(false);
          if (discardRecRef.current) {
            mediaChunksRef.current = [];
            setOrbState("idle");
            return;
          }
          const mime = rec.mimeType || preferredMime || "audio/webm";
          const blob = new Blob(mediaChunksRef.current, { type: mime });
          if (blob.size < 1600) {
            setOrbState("idle");
            setErrorMsg("Suara terlalu pendek atau belum masuk. Tekan mic, bicara jelas, lalu tekan Kirim ya.");
            return;
          }
          const b64 = await blobToBase64(blob);
          if (sendCommandRef.current) {
            await sendCommandRef.current({
              text: inputText.trim() || undefined,
              audioBase64: b64,
              audioMimeType: mime,
              imagesList: pendingImagesRef.current,
            });
          }
        };
        try { rec.start(250); } catch (e) { rec.start(); }
        setRecording(true);
        setOrbState("listening");
      } catch (e) {
        setOrbState("idle");
        setErrorMsg("Izin mikrofon ditolak atau tidak tersedia di perangkat ini.");
      }
    };

    const handlePickImages = async (fileList) => {
      const files = Array.from(fileList || []).filter((f) => f && ((f.type && f.type.startsWith("image/")) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || "")));
      if (!files.length) return;
      setAttachMenuOpen(false);
      try {
        const room = Math.max(0, 4 - pendingImagesRef.current.length);
        if (room <= 0) {
          setErrorMsg("Maksimal 4 gambar dalam sekali kirim.");
          return;
        }
        const batch = [];
        for (const f of files.slice(0, room)) {
          const compressed = await compressImageToBase64(f);
          batch.push({
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: f.name || "gambar.jpg",
            ...compressed,
          });
        }
        setPendingImages((prev) => prev.concat(batch).slice(0, 4));
        setErrorMsg("");
      } catch (e) {
        setErrorMsg(e && e.message ? e.message : "Gagal memproses gambar.");
      }
    };

    // Dragging floating orb
    const onOrbPointerDown = (e) => {
      if (e.button && e.button !== 0) return;
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origRight: orbPos.right,
        origBottom: orbPos.bottom,
        moved: false,
      };
    };
    useEffect(() => {
      const onMove = (e) => {
        if (!dragRef.current) return;
        const dx = dragRef.current.startX - e.clientX;
        const dy = dragRef.current.startY - e.clientY;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) dragRef.current.moved = true;
        if (!dragRef.current.moved) return;
        const nextRight = Math.max(10, Math.min(window.innerWidth - 70, dragRef.current.origRight + dx));
        const nextBottom = Math.max(16, Math.min(window.innerHeight - 90, dragRef.current.origBottom + dy));
        setOrbPos({ right: nextRight, bottom: nextBottom });
      };
      const onUp = () => {
        if (!dragRef.current) return;
        const wasMoved = dragRef.current.moved;
        dragRef.current = null;
        if (wasMoved) {
          try { window.localStorage.setItem(ORB_POS_KEY, JSON.stringify(orbPos)); } catch (e) {}
        } else {
          setOpen(true);
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      return () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
    }, [orbPos]);

    const productsList = (api.getContextSnapshot ? api.getContextSnapshot(aliases, false).products : []) || [];
    const ctxWallets = (api.getContextSnapshot ? api.getContextSnapshot(aliases, false).wallets : []) || [];
    const isNarrow = typeof window !== "undefined" ? window.innerWidth <= 600 : false;

    const renderDraftCard = (msg, d) => {
      const isSaved = d.status === "saved";
      const isCancelled = d.status === "cancelled";
      const inputMini = {
        width: "100%",
        boxSizing: "border-box",
        border: "1px solid #CBD9D6",
        borderRadius: 7,
        padding: "5px 7px",
        fontSize: 12,
        background: "#fff",
        color: "#1E2A2A",
        outline: "none",
      };

      const isBatch = d.type === "purchase_stock" && Array.isArray(d.items);
      const batchNorm = isBatch ? normalizePurchaseDraftItems(d.items) : [];
      const batchAlloc = isBatch ? allocateBatchHppClient(batchNorm, d.totalCost) : null;
      const isCreateSingle = d.type === "create_product";
      const singleQty = isCreateSingle ? Math.max(1, Math.round(Number(d.stock) || 1)) : 1;
      const singleTotalBuy = isCreateSingle ? Math.max(0, Math.round(Number(d.totalCost) || (Number(d.hpp) || 0) * singleQty)) : 0;
      const singleHpp = isCreateSingle ? Math.round(singleTotalBuy / singleQty) : 0;
      const singleSell = isCreateSingle ? Math.max(0, Math.round(Number(d.price) || 0)) : 0;

      const showPriceJump = isBatch && batchAlloc
        ? batchNorm.filter((it, idx) => {
            const p = it.forceNew ? null : matchProduct(it.productName || it.spokenName, it.productId, productsList, aliases);
            const hppBaru = batchAlloc.rows[idx] ? batchAlloc.rows[idx].hppPerPcs : 0;
            return p && p.hpp > 0 && hppBaru > p.hpp * 1.05;
          })
        : [];
      return h(
        "div",
        {
          key: d.idx,
          style: {
            marginTop: 8,
            padding: "10px 11px",
            borderRadius: 12,
            border: `1px solid ${isSaved ? "#86EFAC" : d.locked ? "#FCD34D" : "#D6E2DF"}`,
            background: isSaved ? "#F0FDF4" : isCancelled ? "#F3F4F6" : d.locked ? "#FFFBEB" : "#FFFFFF",
            opacity: isCancelled ? 0.6 : 1,
          },
        },
        h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 } },
          h("span", { style: { fontSize: 11, fontWeight: 800, color: isSaved ? "#15803D" : d.locked ? "#92400E" : "#1F5E5B", textTransform: "uppercase", letterSpacing: 0.3 } },
            isBatch ? `Belanja & HPP (${batchNorm.length} item)` : ActionLabel(d.type),
          ),
          d.supplierName && isBatch ? h("span", { style: { fontSize: 10.5, fontWeight: 700, color: "#4B6361", background: "#EEF4F2", padding: "2px 7px", borderRadius: 99 } }, d.supplierName) : null,
          isSaved ? h("span", { style: { fontSize: 11, fontWeight: 700, color: "#15803D" } }, "Tersimpan") : null,
          isCancelled ? h("span", { style: { fontSize: 11, color: "#6B7280" } }, "Dibatalkan") : null,
        ),
        !isBatch && !isCreateSingle ? h("div", { style: { fontSize: 13.5, fontWeight: 700, color: "#1E2A2A", marginTop: 4 } }, d.summary) : null,

        // === INTERACTIVE SHOPEE / BATCH HPP TABLE ===
        isBatch && batchAlloc
          ? h("div", { style: { marginTop: 8, display: "flex", flexDirection: "column", gap: 8 } },
              batchNorm.map((it, ri) => {
                const rowCalc = batchAlloc.rows[ri] || { totalPcs: 1, hppPerPcs: 0, allocatedTotal: 0, extraFeeShare: 0 };
                const matched = it.forceNew ? null : matchProduct(it.productName || it.spokenName, it.productId, productsList, aliases);
                const sellVal = Math.max(0, Math.round(Number(it.suggestedPrice) || 0));
                const profitVal = sellVal - rowCalc.hppPerPcs;
                return h("div", {
                  key: it.rowId || ri,
                  style: {
                    background: "#F7FAF9",
                    border: "1px solid #DDE7E4",
                    borderRadius: 10,
                    padding: "8px 9px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  },
                },
                  // Row 1: Editable name + badge + delete
                  h("div", { style: { display: "flex", alignItems: "center", gap: 5 } },
                    d.status === "pending"
                      ? h("input", {
                          type: "text",
                          value: it.productName || "",
                          "aria-label": "Nama produk",
                          placeholder: "Nama produk",
                          onChange: (e) => {
                            const val = e.target.value;
                            patchDraft(msg.id, d.idx, (cur) => ({
                              ...cur,
                              items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (
                                ix === ri
                                  ? { ...x, productName: val, spokenName: val, productId: "", linkedManually: false }
                                  : x
                              )),
                            }));
                          },
                          style: { ...inputMini, fontWeight: 700, flex: 1, minWidth: 0 },
                        })
                      : h("div", { style: { flex: 1, minWidth: 0 } },
                          h("div", { style: { fontWeight: 700, fontSize: 12.5 } }, it.productName),
                          it.rawReceiptName && norm(it.rawReceiptName) !== norm(it.productName)
                            ? h("div", { style: { fontSize: 10, color: "#166534", marginTop: 1 } }, `Dari nota: ${it.rawReceiptName}`)
                            : null,
                          it.shopName ? h("div", { style: { fontSize: 10, color: "#64748B", marginTop: 1 } }, it.shopName) : null,
                        ),
                    h("span", {
                      className: "notranslate",
                      translate: "no",
                      style: {
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "2px 6px",
                        borderRadius: 99,
                        whiteSpace: "nowrap",
                        background: matched ? "#DCFCE7" : "#FEF3C7",
                        color: matched ? "#166534" : "#92400E",
                      },
                    }, matched ? "Stok +" : "Baru"),
                    d.status === "pending" && batchNorm.length > 1
                      ? h("button", {
                          type: "button",
                          "aria-label": "Hapus baris",
                          onClick: () => patchDraft(msg.id, d.idx, (cur) => ({
                            ...cur,
                            items: normalizePurchaseDraftItems(cur.items).filter((_, ix) => ix !== ri),
                          })),
                          style: { border: "none", background: "#FEE2E2", color: "#B91C1C", borderRadius: 6, width: 22, height: 22, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
                        }, "×")
                      : null,
                  ),
                  // Row 1b: 1-tap existing product matching & auto-alias (pending only)
                  d.status === "pending"
                    ? (() => {
                        const rowPickerKey = `${msg.id}:${d.idx}:${it.rowId || ri}`;
                        const pickerOpen = linkPickerKey === rowPickerKey;
                        const receiptRef = String(it.rawReceiptName || it.productName || "").trim();
                        const receiptDiffers = Boolean(matched && receiptRef && norm(receiptRef) !== norm(matched.name));
                        const suggestions = !matched && !pickerOpen
                          ? suggestSimilarProducts(receiptRef || it.productName, productsList, aliases, 3)
                          : [];
                        const pickProduct = (prod) => {
                          patchDraft(msg.id, d.idx, (cur) => ({
                            ...cur,
                            items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (
                              ix === ri
                                ? {
                                    ...x,
                                    productId: prod.id,
                                    productName: prod.name,
                                    spokenName: prod.name,
                                    rawReceiptName: x.rawReceiptName || x.productName || x.spokenName || prod.name,
                                    forceNew: false,
                                    linkedManually: true,
                                  }
                                : x
                            )),
                          }));
                          setLinkPickerKey(null);
                          setLinkPickerQuery("");
                        };
                        const unlinkAsNew = () => {
                          patchDraft(msg.id, d.idx, (cur) => ({
                            ...cur,
                            items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (
                              ix === ri
                                ? {
                                    ...x,
                                    productId: "",
                                    productName: x.rawReceiptName || x.productName,
                                    spokenName: x.rawReceiptName || x.productName,
                                    forceNew: true,
                                    linkedManually: false,
                                  }
                                : x
                            )),
                          }));
                          setLinkPickerKey(null);
                        };
                        const pickerMatches = pickerOpen
                          ? (() => {
                              const pq = norm(linkPickerQuery);
                              if (!pq) {
                                const sug = suggestSimilarProducts(receiptRef || it.productName, productsList, aliases, 5);
                                const sugIds = new Set(sug.map((s) => s.id));
                                const rest = productsList.filter((p) => !sugIds.has(p.id)).slice(0, Math.max(0, 6 - sug.length));
                                return sug.concat(rest).slice(0, 6);
                              }
                              const tokens = pq.split(" ").filter(Boolean);
                              return productsList
                                .filter((p) => {
                                  const pn = norm(p.name);
                                  return tokens.every((t) => pn.includes(t));
                                })
                                .slice(0, 8);
                            })()
                          : [];

                        return h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
                          matched
                            ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap", fontSize: 10.5, background: "#ECFDF5", border: "1px solid #BBF7D0", borderRadius: 7, padding: "4px 7px", color: "#166534" } },
                                h("div", { style: { minWidth: 0, flex: 1, lineHeight: 1.3 } },
                                  receiptDiffers
                                    ? h("span", null, `Dari nota: "${receiptRef}" `, h("strong", null, "(otomatis diingat)"))
                                    : h("span", null, `Cocok stok: `, h("strong", null, matched.name)),
                                ),
                                h("div", { style: { display: "flex", gap: 4, flexShrink: 0 } },
                                  h("button", {
                                    type: "button",
                                    onClick: () => {
                                      setLinkPickerKey(pickerOpen ? null : rowPickerKey);
                                      setLinkPickerQuery("");
                                    },
                                    style: { border: "1px solid #86EFAC", background: "#fff", color: "#166534", borderRadius: 6, padding: "2px 6px", fontSize: 10, fontWeight: 700, cursor: "pointer" },
                                  }, pickerOpen ? "Tutup" : "Ganti"),
                                  h("button", {
                                    type: "button",
                                    onClick: unlinkAsNew,
                                    style: { border: "1px solid #FDE68A", background: "#FFFBEB", color: "#92400E", borderRadius: 6, padding: "2px 6px", fontSize: 10, fontWeight: 700, cursor: "pointer" },
                                  }, "Jadikan Baru"),
                                ),
                              )
                            : h("div", { style: { display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" } },
                                suggestions.length > 0
                                  ? h("span", { style: { fontSize: 10, color: "#64748B", fontWeight: 700 } }, "Mirip:")
                                  : null,
                                suggestions.map((s) => h("button", {
                                  key: s.id,
                                  type: "button",
                                  onClick: () => pickProduct(s),
                                  title: `Sambungkan ke ${s.name} (otomatis diingat)`,
                                  style: { border: "1px solid #1F5E5B", background: "#E8F3F1", color: "#123D3B", borderRadius: 99, padding: "2px 8px", fontSize: 10.5, fontWeight: 700, cursor: "pointer", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                                }, `↳ ${s.name}`)),
                                h("button", {
                                  type: "button",
                                  onClick: () => {
                                    setLinkPickerKey(pickerOpen ? null : rowPickerKey);
                                    setLinkPickerQuery("");
                                  },
                                  style: { border: "1px dashed #64748B", background: "#fff", color: "#334155", borderRadius: 99, padding: "2px 8px", fontSize: 10, fontWeight: 700, cursor: "pointer" },
                                }, pickerOpen ? "Tutup" : "Pilih Produk"),
                              ),
                          pickerOpen
                            ? h("div", { style: { background: "#fff", border: "1px solid #99B8B4", borderRadius: 8, padding: 6, display: "flex", flexDirection: "column", gap: 4 } },
                                h("input", {
                                  type: "text",
                                  value: linkPickerQuery,
                                  autoFocus: true,
                                  placeholder: "Cari nama produk di toko...",
                                  onChange: (e) => setLinkPickerQuery(e.target.value),
                                  style: { ...inputMini, fontSize: 11.5, padding: "5px 8px" },
                                }),
                                pickerMatches.length === 0
                                  ? h("div", { style: { fontSize: 10.5, color: "#64748B", padding: "3px 4px" } }, "Tidak ditemukan. Biarkan sebagai produk Baru.")
                                  : h("div", { style: { display: "flex", flexDirection: "column", gap: 3, maxHeight: 138, overflowY: "auto" } },
                                      pickerMatches.map((pm) => h("button", {
                                        key: pm.id,
                                        type: "button",
                                        onClick: () => pickProduct(pm),
                                        style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, width: "100%", textAlign: "left", border: "1px solid #E2E8F0", background: "#F8FAFC", borderRadius: 6, padding: "5px 7px", fontSize: 11, color: "#1E2A2A", cursor: "pointer" },
                                      },
                                        h("span", { style: { fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, pm.name),
                                        h("span", { className: "notranslate", translate: "no", style: { fontSize: 10, color: "#64748B", whiteSpace: "nowrap", flexShrink: 0 } }, `Stok ${Number(pm.stock) || 0}`),
                                      )),
                                    ),
                              )
                            : null,
                        );
                      })()
                    : null,
                  // Row 2: Pcs | Subtotal (Rp) | Harga Jual (Rp)
                  h("div", { style: { display: "grid", gridTemplateColumns: "62px 1fr 1fr", gap: 6 } },
                    h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                      "Pcs",
                      d.status === "pending"
                        ? h("input", {
                            type: "number",
                            min: 1,
                            inputMode: "numeric",
                            value: it.totalPcs || "",
                            onChange: (e) => {
                              const n = Math.max(1, Math.round(Number(e.target.value) || 1));
                              patchDraft(msg.id, d.idx, (cur) => ({
                                ...cur,
                                items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (ix === ri ? { ...x, totalPcs: n } : x)),
                              }));
                            },
                            style: { ...inputMini, textAlign: "center", fontWeight: 700, fontVariantNumeric: "tabular-nums" },
                          })
                        : h("span", { style: { fontSize: 12, color: "#1E2A2A", fontWeight: 700 } }, `${rowCalc.totalPcs}`),
                    ),
                    h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                      "Subtotal Rp",
                      d.status === "pending"
                        ? h("input", {
                            type: "number",
                            min: 0,
                            inputMode: "numeric",
                            value: it.lineSubtotal || "",
                            placeholder: "0",
                            onChange: (e) => {
                              const n = Math.max(0, Math.round(Number(e.target.value) || 0));
                              patchDraft(msg.id, d.idx, (cur) => ({
                                ...cur,
                                items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (ix === ri ? { ...x, lineSubtotal: n } : x)),
                              }));
                            },
                            style: { ...inputMini, fontVariantNumeric: "tabular-nums" },
                          })
                        : h("span", { style: { fontSize: 12, color: "#1E2A2A", fontWeight: 700 } }, fmtRp(it.lineSubtotal)),
                    ),
                    h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                      "Jual Rp",
                      d.status === "pending"
                        ? h("input", {
                            type: "number",
                            min: 0,
                            inputMode: "numeric",
                            value: it.suggestedPrice || "",
                            placeholder: matched ? String(matched.price || 0) : "Opsional",
                            onChange: (e) => {
                              const n = Math.max(0, Math.round(Number(e.target.value) || 0));
                              patchDraft(msg.id, d.idx, (cur) => ({
                                ...cur,
                                items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (ix === ri ? { ...x, suggestedPrice: n } : x)),
                              }));
                            },
                            style: { ...inputMini, fontVariantNumeric: "tabular-nums" },
                          })
                        : h("span", { style: { fontSize: 12, color: "#1E2A2A", fontWeight: 700 } }, sellVal > 0 ? fmtRp(sellVal) : "-"),
                    ),
                  ),
                  // Row 3: Live calculated HPP/pcs & margin
                  h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5, paddingTop: 2, flexWrap: "wrap", gap: 4 } },
                    h("span", { className: "notranslate", translate: "no", style: { background: "#E8F3F1", color: "#123D3B", padding: "2px 8px", borderRadius: 99, fontWeight: 800, fontVariantNumeric: "tabular-nums" } },
                      `HPP: ${fmtRp(rowCalc.hppPerPcs)} /pcs`,
                    ),
                    rowCalc.extraFeeShare !== 0
                      ? h("span", { className: "notranslate", translate: "no", style: { fontSize: 10.5, color: "#64748B", fontVariantNumeric: "tabular-nums" } },
                          `${rowCalc.extraFeeShare > 0 ? "+" : ""}${fmtRp(rowCalc.extraFeeShare)} ongkir/selisih`,
                        )
                      : null,
                    sellVal > 0
                      ? h("span", { className: "notranslate", translate: "no", style: { fontSize: 11, fontWeight: 800, color: profitVal >= 0 ? "#15803D" : "#B91C1C", fontVariantNumeric: "tabular-nums" } },
                          `${profitVal >= 0 ? "Untung" : "Rugi"} ${fmtRp(profitVal)}/pcs`,
                        )
                      : null,
                  ),
                );
              }),
              // Add row + Editable Grand Total Summary Bar
              d.status === "pending"
                ? h("button", {
                    type: "button",
                    onClick: () => patchDraft(msg.id, d.idx, (cur) => ({
                      ...cur,
                      items: [
                        ...normalizePurchaseDraftItems(cur.items),
                        { rowId: `row_${Date.now()}`, productName: "", spokenName: "", qty: 1, isiPcs: 1, totalPcs: 1, lineSubtotal: 0, suggestedPrice: 0 },
                      ],
                    })),
                    style: { alignSelf: "flex-start", border: "1px dashed #94A3B8", background: "#fff", color: "#1F5E5B", borderRadius: 8, padding: "4px 10px", fontSize: 11.5, fontWeight: 700, cursor: "pointer" },
                  }, "+ Tambah Baris")
                : null,
              h("div", { style: { background: "#EEF4F2", borderRadius: 10, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 } },
                d.status === "pending"
                  ? h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 11.5 } },
                      h("span", { style: { color: "#4B6361", fontWeight: 600, whiteSpace: "nowrap" } }, "Toko / Supplier"),
                      h("input", {
                        type: "text",
                        value: d.supplierName || "",
                        "aria-label": "Nama toko atau supplier",
                        placeholder: "Mis. Shopee / Toko Grosir",
                        onChange: (e) => {
                          const val = e.target.value;
                          patchDraft(msg.id, d.idx, (cur) => ({ ...cur, supplierName: val }));
                        },
                        style: { ...inputMini, width: 155, textAlign: "right", fontWeight: 700 },
                      }),
                    )
                  : null,
                (() => {
                  const curSumber = inferPurchaseSumber(d);
                  const sumberOpts = [
                    { key: "laci", label: "Laci Tunai" },
                    { key: "saldo", label: "Saldo / TF" },
                    { key: "modal", label: "Modal Kulakan" },
                    { key: "cadangan", label: "Cadangan" },
                  ];
                  return h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
                    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 } },
                      h("span", { style: { color: "#4B6361", fontWeight: 600 } }, "Dibayar dari"),
                      d.status !== "pending"
                        ? h("span", { style: { fontWeight: 700, color: "#123D3B" } }, purchaseSumberLabel(curSumber))
                        : null,
                    ),
                    d.status === "pending"
                      ? h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 } },
                          sumberOpts.map((opt) => {
                            const active = curSumber === opt.key;
                            return h("button", {
                              key: opt.key,
                              type: "button",
                              onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, sumber: opt.key })),
                              style: {
                                padding: "5px 6px",
                                borderRadius: 7,
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: "pointer",
                                border: active ? "1.5px solid #1F5E5B" : "1px solid #CBD9D6",
                                background: active ? "#1F5E5B" : "#fff",
                                color: active ? "#fff" : "#334745",
                                textAlign: "center",
                              },
                            }, opt.label);
                          }),
                        )
                      : null,
                  );
                })(),
                h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#4B6361" } },
                  h("span", null, "Subtotal barang"),
                  h("span", { className: "notranslate", translate: "no", style: { fontWeight: 700, fontVariantNumeric: "tabular-nums" } }, fmtRp(batchAlloc.rawSubtotal)),
                ),
                h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12 } },
                  h("span", { style: { fontWeight: 800, color: "#123D3B" } }, "Total Nota / Shopee"),
                  d.status === "pending"
                    ? h("input", {
                        type: "number",
                        min: 0,
                        inputMode: "numeric",
                        value: d.totalCost || "",
                        placeholder: String(batchAlloc.rawSubtotal || 0),
                        onChange: (e) => {
                          const n = Math.max(0, Math.round(Number(e.target.value) || 0));
                          patchDraft(msg.id, d.idx, (cur) => ({ ...cur, totalCost: n }));
                        },
                        style: { ...inputMini, width: 122, textAlign: "right", fontWeight: 800, color: "#123D3B", fontVariantNumeric: "tabular-nums" },
                      })
                    : h("span", { className: "notranslate", translate: "no", style: { fontWeight: 800, color: "#123D3B", fontVariantNumeric: "tabular-nums" } }, fmtRp(batchAlloc.effectiveTotal)),
                ),
                batchAlloc.extraFee !== 0
                  ? h("div", { style: { fontSize: 10.5, color: batchAlloc.extraFee > 0 ? "#92400E" : "#15803D", fontWeight: 600 } },
                      batchAlloc.extraFee > 0
                        ? `Selisih ongkir/biaya ${fmtRp(batchAlloc.extraFee)} otomatis dibagi rata ke HPP/pcs.`
                        : `Diskon/potongan ${fmtRp(Math.abs(batchAlloc.extraFee))} otomatis mengurangi HPP/pcs.`,
                    )
                  : null,
              ),
            )
          : null,

        // === INTERACTIVE SINGLE CREATE PRODUCT CARD ===
        isCreateSingle
          ? h("div", { style: { marginTop: 8, display: "flex", flexDirection: "column", gap: 6, background: "#F7FAF9", border: "1px solid #DDE7E4", borderRadius: 10, padding: "8px 9px" } },
              d.status === "pending"
                ? h("input", {
                    type: "text",
                    value: d.productName || "",
                    placeholder: "Nama produk",
                    onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, productName: e.target.value })),
                    style: { ...inputMini, fontWeight: 700 },
                  })
                : h("div", { style: { fontWeight: 700, fontSize: 13 } }, d.productName),
              h("div", { style: { display: "grid", gridTemplateColumns: "62px 1fr 1fr", gap: 6 } },
                h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                  "Pcs",
                  d.status === "pending"
                    ? h("input", {
                        type: "number", min: 1, inputMode: "numeric",
                        value: d.stock || "",
                        onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, stock: Math.max(1, Math.round(Number(e.target.value) || 1)) })),
                        style: { ...inputMini, textAlign: "center", fontWeight: 700 },
                      })
                    : h("span", { style: { fontSize: 12, fontWeight: 700, color: "#1E2A2A" } }, `${singleQty}`),
                ),
                h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                  "Total Beli Rp",
                  d.status === "pending"
                    ? h("input", {
                        type: "number", min: 0, inputMode: "numeric",
                        value: d.totalCost || "",
                        onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, totalCost: Math.max(0, Math.round(Number(e.target.value) || 0)) })),
                        style: { ...inputMini },
                      })
                    : h("span", { style: { fontSize: 12, fontWeight: 700, color: "#1E2A2A" } }, fmtRp(singleTotalBuy)),
                ),
                h("label", { style: { display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: "#64748B", fontWeight: 700 } },
                  "Jual Rp",
                  d.status === "pending"
                    ? h("input", {
                        type: "number", min: 0, inputMode: "numeric",
                        value: d.price || "",
                        placeholder: "Opsional",
                        onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, price: Math.max(0, Math.round(Number(e.target.value) || 0)) })),
                        style: { ...inputMini },
                      })
                    : h("span", { style: { fontSize: 12, fontWeight: 700, color: "#1E2A2A" } }, singleSell > 0 ? fmtRp(singleSell) : "-"),
                ),
              ),
              h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 } },
                h("span", { className: "notranslate", translate: "no", style: { background: "#E8F3F1", color: "#123D3B", padding: "2px 8px", borderRadius: 99, fontWeight: 800 } },
                  `HPP: ${fmtRp(singleHpp)} /pcs`,
                ),
                singleSell > 0
                  ? h("span", { className: "notranslate", translate: "no", style: { fontWeight: 800, color: singleSell >= singleHpp ? "#15803D" : "#B91C1C" } },
                      `${singleSell >= singleHpp ? "Untung" : "Rugi"} ${fmtRp(singleSell - singleHpp)}/pcs`,
                    )
                  : null,
              ),
            )
          : null,

        (d.type === "record_pribadi" || d.type === "add_to_cart") && Array.isArray(d.items) && d.items.length > 0
          ? (() => {
              const isPrive = d.type === "record_pribadi";
              const isPending = d.status === "pending";
              let totalSell = 0;
              let totalHpp = 0;
              let unresolvedCount = 0;
              const rows = d.items.map((it, k) => {
                const spokenTxt = String(it.spokenName || it.productName || "Barang").trim();
                const res = resolveSpokenProduct(spokenTxt, it.productId, it.productName, it.spokenPrice, productsList, aliases, Boolean(it.manualConfirmed));
                const qty = Math.max(1, Math.round(Number(it.qty) || 1));
                const qWarn = checkQtySanity(qty);
                const qtyBlocked = qWarn.suspicious && !it.qtyConfirmed;
                const p = res.best;
                const isOk = res.status === "matched" && Boolean(p) && !qtyBlocked;
                if (!isOk) unresolvedCount += 1;
                if (p) {
                  totalSell += (Number(p.price) || 0) * qty;
                  totalHpp += (Number(p.hpp) || 0) * qty;
                }
                const sKey = `${msg.id}:${d.idx}:${k}`;
                const sQuery = itemSearch[sKey] || "";
                const showPicker = isPending && (!isOk || Boolean(it.pickerOpen) || sQuery.length > 0);
                const searchHits = showPicker && sQuery.trim()
                  ? productsList.filter((pr) => {
                      const qq = norm(sQuery);
                      return norm(pr.name).includes(qq) || norm(pr.category || "").includes(qq) || (Array.isArray(pr.barcodes) && pr.barcodes.some((bc) => norm(bc).includes(qq)));
                    }).slice(0, 5)
                  : [];
                const pickProduct = (prod) => {
                  const differs = norm(spokenTxt) && norm(spokenTxt) !== norm(prod.name);
                  const multiCandidate = Array.isArray(res.candidates) && res.candidates.length > 1;
                  patchDraft(msg.id, d.idx, (cur) => ({
                    ...cur,
                    items: cur.items.map((x, xi) => xi === k ? { ...x, productId: prod.id, productName: prod.name, manualConfirmed: true, rememberAlias: Boolean(differs && !multiCandidate), pickerOpen: false } : x),
                  }));
                  setItemSearch((prev) => ({ ...prev, [sKey]: "" }));
                };
                const badgeBg = res.status === "price_mismatch" || qtyBlocked ? "#FEF3C7" : res.status === "not_found" ? "#FEE2E2" : res.status === "ambiguous" ? "#FFF7ED" : "#DCFCE7";
                const badgeFg = res.status === "price_mismatch" || qtyBlocked ? "#92400E" : res.status === "not_found" ? "#991B1B" : res.status === "ambiguous" ? "#9A3412" : "#166534";
                const badgeTxt = qtyBlocked ? "Cek jumlah!" : res.status === "price_mismatch" ? "Beda harga!" : res.status === "not_found" ? "Belum ada" : res.status === "ambiguous" ? "Pilih dulu" : "Cocok ✓";

                return h("div", {
                  key: k,
                  style: {
                    padding: "7px 8px",
                    borderRadius: 8,
                    background: isOk ? "#F3F7F6" : "#FFFBEB",
                    border: `1px solid ${isOk ? "#DCE5E2" : res.status === "not_found" ? "#FCA5A5" : "#FCD34D"}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  },
                },
                  h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 } },
                    h("div", { style: { minWidth: 0, flex: 1 } },
                      h("div", { style: { display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" } },
                        h("strong", { style: { fontSize: 12, color: "#123D3B" } }, p ? p.name : spokenTxt),
                        h("span", { style: { fontSize: 9.5, fontWeight: 800, padding: "1px 5px", borderRadius: 4, background: badgeBg, color: badgeFg } }, badgeTxt),
                      ),
                      p && norm(spokenTxt) && norm(spokenTxt) !== norm(p.name)
                        ? h("div", { style: { fontSize: 10.5, color: "#64748B" } }, `Diucapkan: "${spokenTxt}"`)
                        : null,
                      p
                        ? h("div", { className: "notranslate", translate: "no", style: { fontSize: 11, color: "#1F5E5B", fontWeight: 700 } },
                            `${fmtRp(p.price)}/pcs × ${qty} = ${fmtRp((Number(p.price) || 0) * qty)}${isBos && Number(p.hpp) > 0 ? ` · HPP ${fmtRp(p.hpp)}` : ""}${p.stock !== undefined ? ` · stok ${p.stock}` : ""}`)
                        : h("div", { style: { fontSize: 10.5, color: "#9A3412" } }, res.reason),
                    ),
                    isPending
                      ? h("div", { style: { display: "flex", alignItems: "center", gap: 3, flexShrink: 0 } },
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, qty: Math.max(1, qty - 1), qtyConfirmed: true } : x) })),
                            style: { width: 24, height: 24, borderRadius: 6, border: "1px solid #CBD9D6", background: "#fff", fontWeight: 800, cursor: "pointer", padding: 0 },
                          }, "−"),
                          h("span", { style: { minWidth: 20, textAlign: "center", fontSize: 12, fontWeight: 800 } }, qty),
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, qty: qty + 1, qtyConfirmed: true } : x) })),
                            style: { width: 24, height: 24, borderRadius: 6, border: "1px solid #CBD9D6", background: "#fff", fontWeight: 800, cursor: "pointer", padding: 0 },
                          }, "+"),
                          d.items.length > 1
                            ? h("button", {
                                type: "button",
                                title: "Hapus baris",
                                onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.filter((_, xi) => xi !== k) })),
                                style: { width: 22, height: 24, borderRadius: 6, border: "1px solid #FECACA", background: "#fff", color: "#991B1B", fontSize: 11, fontWeight: 800, cursor: "pointer", padding: 0 },
                              }, "×")
                            : null,
                        )
                      : h("span", { style: { fontSize: 11.5, fontWeight: 700, color: "#123D3B" } }, `×${qty}`),
                  ),

                  // Price mismatch alert
                  isPending && res.status === "price_mismatch" && p
                    ? h("div", { style: { fontSize: 11, color: "#92400E", background: "#FEF3C7", padding: "5px 7px", borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" } },
                        h("span", null, `Diucapkan ${fmtRp(it.spokenPrice)} · Di data ${fmtRp(p.price)}`),
                        h("div", { style: { display: "flex", gap: 4 } },
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, productId: p.id, productName: p.name, manualConfirmed: true } : x) })),
                            style: { padding: "3px 7px", borderRadius: 5, border: "none", background: "#92400E", color: "#fff", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                          }, "Pakai harga data"),
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, pickerOpen: true } : x) })),
                            style: { padding: "3px 7px", borderRadius: 5, border: "1px solid #92400E", background: "#fff", color: "#92400E", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                          }, "Ganti barang"),
                        ),
                      )
                    : null,

                  // Suspicious qty alert (e.g. STT heard "1000" instead of Rp 1.000)
                  isPending && qtyBlocked
                    ? h("div", { style: { fontSize: 11, color: "#92400E", background: "#FEF3C7", padding: "5px 7px", borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" } },
                        h("span", null, qWarn.warning),
                        h("div", { style: { display: "flex", gap: 4 } },
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, qty: 1, qtyConfirmed: true } : x) })),
                            style: { padding: "3px 7px", borderRadius: 5, border: "none", background: "#1F5E5B", color: "#fff", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                          }, "Ubah jadi 1"),
                          h("button", {
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, qtyConfirmed: true } : x) })),
                            style: { padding: "3px 7px", borderRadius: 5, border: "1px solid #92400E", background: "#fff", color: "#92400E", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                          }, `Benar ${qty}`),
                        ),
                      )
                    : null,

                  // Candidate chips & live search picker
                  showPicker
                    ? h("div", { style: { display: "flex", flexDirection: "column", gap: 4, paddingTop: 3 } },
                        !sQuery.trim() && res.candidates.filter((c) => !(res.status === "price_mismatch" && p && !it.pickerOpen && c.product.id === p.id)).length > 0
                          ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 4 } },
                              res.candidates.filter((c) => !(res.status === "price_mismatch" && p && !it.pickerOpen && c.product.id === p.id)).map((c) =>
                                h("button", {
                                  key: c.product.id,
                                  type: "button",
                                  onClick: () => pickProduct(c.product),
                                  style: { padding: "4px 8px", borderRadius: 6, border: "1px solid #1F5E5B", background: "#fff", color: "#123D3B", fontSize: 11, fontWeight: 700, cursor: "pointer", textAlign: "left" },
                                }, `${c.product.name} · ${fmtRp(c.product.price)}${c.product.stock !== undefined ? ` (${c.product.stock})` : ""}`),
                              ),
                            )
                          : null,
                        h("input", {
                          type: "text",
                          value: sQuery,
                          placeholder: "Cari nama / kategori produk lain...",
                          onChange: (e) => setItemSearch((prev) => ({ ...prev, [sKey]: e.target.value })),
                          style: { ...inputMini, fontSize: 11.5 },
                        }),
                        searchHits.length > 0
                          ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 4 } },
                              searchHits.map((pr) =>
                                h("button", {
                                  key: pr.id,
                                  type: "button",
                                  onClick: () => pickProduct(pr),
                                  style: { padding: "4px 8px", borderRadius: 6, border: "1px solid #0F766E", background: "#E8F3F1", color: "#123D3B", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                                }, `${pr.name} · ${fmtRp(pr.price)}`),
                              ),
                            )
                          : sQuery.trim()
                            ? h("div", { style: { fontSize: 10.5, color: "#64748B" } }, "Tidak ketemu di daftar produk.")
                            : null,
                      )
                    : null,

                  // Toggle "Ganti" & Remember Alias checkbox when resolved with a different spoken phrase
                  isPending && isOk && p
                    ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" } },
                        norm(spokenTxt) && norm(spokenTxt) !== norm(p.name)
                          ? h("label", { style: { display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: "#0F5C56", cursor: "pointer", fontWeight: 600 } },
                              h("input", {
                                type: "checkbox",
                                checked: Boolean(it.rememberAlias),
                                onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, rememberAlias: e.target.checked } : x) })),
                              }),
                              `Ingat "${spokenTxt}" → ${p.name}`,
                            )
                          : h("span", null),
                        !it.pickerOpen
                          ? h("button", {
                              type: "button",
                              onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, items: cur.items.map((x, xi) => xi === k ? { ...x, pickerOpen: true } : x) })),
                              style: { border: "none", background: "none", color: "#1F5E5B", fontSize: 10.5, fontWeight: 700, cursor: "pointer", padding: 0 },
                            }, "Ganti")
                          : null,
                      )
                    : null,
                );
              });

              return h("div", { style: { marginTop: 6, display: "flex", flexDirection: "column", gap: 5 } },
                rows,
                isPrive && isPending
                  ? h("div", { style: { display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", paddingTop: 2 } },
                      h("span", { style: { fontSize: 10.5, color: "#556664", fontWeight: 700 } }, "Diambil:"),
                      ["Pemilik", "Adik", "Ibu", "Keluarga"].map((who) =>
                        h("button", {
                          key: who,
                          type: "button",
                          onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, penerima: who })),
                          style: {
                            padding: "2px 7px", borderRadius: 5, fontSize: 10.5, fontWeight: 700, cursor: "pointer",
                            border: `1px solid ${(d.penerima || "").toLowerCase().includes(who.toLowerCase()) ? "#1F5E5B" : "#CBD9D6"}`,
                            background: (d.penerima || "").toLowerCase().includes(who.toLowerCase()) ? "#E8F3F1" : "#fff",
                            color: "#123D3B",
                          },
                        }, who),
                      ),
                    )
                  : (isPrive && d.penerima ? h("div", { style: { fontSize: 11, color: "#556664" } }, `Penerima: ${d.penerima}`) : null),
                totalSell > 0
                  ? h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 11.5, padding: "4px 6px", borderRadius: 6, background: "#E8F3F1", color: "#123D3B", fontWeight: 800 } },
                      h("span", null, isPrive ? "Total Nilai Jual" : "Perkiraan Total"),
                      h("span", { className: "notranslate", translate: "no" }, `${fmtRp(totalSell)}${isPrive && isBos && totalHpp > 0 ? ` · HPP ${fmtRp(totalHpp)}` : ""}`),
                    )
                  : null,
                isPending && unresolvedCount > 0
                  ? h("div", { style: { fontSize: 10.5, color: "#9A3412", fontWeight: 700 } },
                      `Pilih / konfirmasi ${unresolvedCount} barang bertanda kuning/merah sebelum ${isPrive ? "simpan" : "masuk keranjang"}.`)
                  : null,
              );
            })()
          : null,
        d.type === "add_wallet_tx" && (Number(d.amount) > 0 || d.walletName || d.kind)
          ? (() => {
              const curPocket = d.pocket === "saldo" ? "saldo" : "tunai";
              const curToPocket = d.kind === "transfer"
                ? (d.toPocket === "saldo" ? "saldo" : (d.toPocket === "tunai" ? "tunai" : (curPocket === "saldo" ? "tunai" : "saldo")))
                : null;
              return h("div", { style: { marginTop: 6, padding: "7px 8px", borderRadius: 8, background: "#F3F7F6", fontSize: 11.5, color: "#334745", display: "flex", flexDirection: "column", gap: 6 } },
                h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 } },
                  h("span", { style: { fontWeight: 700, color: d.kind === "masuk" ? "#15803D" : d.kind === "transfer" ? "#1D4ED8" : "#B91C1C" } },
                    `${d.kind === "masuk" ? "Masuk" : d.kind === "transfer" ? "Transfer" : "Keluar"} · ${curPocket === "saldo" ? "Saldo" : "Tunai"}${d.kind === "transfer" ? ` → ${curToPocket === "saldo" ? "Saldo" : "Tunai"}` : ""}${d.walletName ? ` · ${d.walletName}` : ""}`,
                  ),
                  Number(d.amount) > 0 ? h("span", { className: "notranslate", translate: "no", style: { fontWeight: 800, color: "#123D3B" } }, fmtRp(d.amount)) : null,
                ),
                d.status === "pending"
                  ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 } },
                      h("div", { style: { display: "flex", alignItems: "center", gap: 4 } },
                        h("span", { style: { fontSize: 10.5, color: "#64748B", fontWeight: 700 } }, d.kind === "transfer" ? "Dari:" : "Kantong:"),
                        ["tunai", "saldo"].map((pk) =>
                          h("button", {
                            key: pk,
                            type: "button",
                            onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, pocket: pk })),
                            style: {
                              padding: "3px 8px", borderRadius: 6, fontSize: 10.5, fontWeight: 700, cursor: "pointer",
                              border: curPocket === pk ? "1.5px solid #1F5E5B" : "1px solid #CBD9D6",
                              background: curPocket === pk ? "#1F5E5B" : "#fff",
                              color: curPocket === pk ? "#fff" : "#334745",
                            },
                          }, pk === "saldo" ? "Saldo" : "Tunai"),
                        ),
                      ),
                      d.kind === "transfer"
                        ? h("div", { style: { display: "flex", alignItems: "center", gap: 4 } },
                            h("span", { style: { fontSize: 10.5, color: "#64748B", fontWeight: 700 } }, "Ke:"),
                            ["tunai", "saldo"].map((pk) =>
                              h("button", {
                                key: pk,
                                type: "button",
                                onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, toPocket: pk })),
                                style: {
                                  padding: "3px 8px", borderRadius: 6, fontSize: 10.5, fontWeight: 700, cursor: "pointer",
                                  border: curToPocket === pk ? "1.5px solid #1D4ED8" : "1px solid #CBD9D6",
                                  background: curToPocket === pk ? "#1D4ED8" : "#fff",
                                  color: curToPocket === pk ? "#fff" : "#334745",
                                },
                              }, pk === "saldo" ? "Saldo" : "Tunai"),
                            ),
                          )
                        : null,
                    )
                  : null,
              );
            })()
          : null,
        d.type === "record_piutang"
          ? h("div", { style: { marginTop: 6, padding: "8px 9px", borderRadius: 8, background: "#FFF7ED", border: "1px solid #FED7AA", fontSize: 12, color: "#7C2D12", display: "flex", flexDirection: "column", gap: 5 } },
              d.status === "pending"
                ? h("div", { style: { display: "grid", gridTemplateColumns: "1fr 110px", gap: 6 } },
                    h("input", {
                      type: "text",
                      value: d.customerName || d.penerima || "",
                      placeholder: "Nama pelanggan",
                      onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, customerName: e.target.value })),
                      style: { ...inputMini, fontWeight: 700 },
                    }),
                    h("input", {
                      type: "number",
                      min: 0,
                      inputMode: "numeric",
                      value: d.amount || "",
                      placeholder: "Nominal Rp",
                      onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, amount: Math.max(0, Math.round(Number(e.target.value) || 0)) })),
                      style: { ...inputMini, fontWeight: 700 },
                    }),
                  )
                : h("div", { style: { display: "flex", justifyContent: "space-between", fontWeight: 700 } },
                    h("span", null, d.customerName || d.penerima),
                    h("span", { className: "notranslate", translate: "no" }, fmtRp(d.amount)),
                  ),
              Array.isArray(d.items) && d.items.length > 0
                ? h("div", { style: { fontSize: 11, color: "#9A3412" } },
                    d.items.map((it) => `${it.productName || it.spokenName} ×${Math.max(1, Math.round(Number(it.qty) || 1))}`).join(", "))
                : null,
            )
          : null,
        d.type === "pay_piutang"
          ? h("div", { style: { marginTop: 6, padding: "8px 9px", borderRadius: 8, background: "#ECFDF5", border: "1px solid #BBF7D0", fontSize: 12, color: "#14532D", display: "flex", flexDirection: "column", gap: 5 } },
              d.status === "pending"
                ? h("div", { style: { display: "grid", gridTemplateColumns: "1fr 100px 84px", gap: 5 } },
                    h("input", {
                      type: "text",
                      value: d.customerName || d.penerima || "",
                      placeholder: "Nama pelanggan",
                      onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, customerName: e.target.value })),
                      style: { ...inputMini, fontWeight: 700 },
                    }),
                    h("input", {
                      type: "number",
                      min: 0,
                      inputMode: "numeric",
                      value: d.amount || "",
                      placeholder: "0 = Lunas",
                      onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, amount: Math.max(0, Math.round(Number(e.target.value) || 0)) })),
                      style: { ...inputMini, fontWeight: 700 },
                    }),
                    h("select", {
                      value: (d.paymentMethod || "tunai").toLowerCase().includes("trans") ? "transfer" : "tunai",
                      onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, paymentMethod: e.target.value })),
                      style: { ...inputMini, padding: "4px 4px", fontSize: 11 },
                    },
                      h("option", { value: "tunai" }, "Tunai"),
                      h("option", { value: "transfer" }, "Transfer"),
                    ),
                  )
                : h("div", { style: { display: "flex", justifyContent: "space-between", fontWeight: 700 } },
                    h("span", null, `${d.customerName || d.penerima} · ${(d.paymentMethod || "tunai").toLowerCase().includes("trans") ? "Transfer" : "Tunai"}`),
                    h("span", { className: "notranslate", translate: "no" }, Number(d.amount) > 0 ? fmtRp(d.amount) : "Lunas semua"),
                  ),
              d.status === "pending" && !(Number(d.amount) > 0)
                ? h("div", { style: { fontSize: 10.5, color: "#166534" } }, "Nominal 0 / kosong akan otomatis melunasi seluruh sisa kasbon.")
                : null,
            )
          : null,
        d.type === "adjust_stock"
          ? (() => {
              const stRes = resolveSpokenProduct(d.productQuery || d.productName || "", d.productId, d.productName, 0, productsList, aliases, Boolean(d.manualConfirmed));
              const pMatch = stRes.status === "matched" ? stRes.best : null;
              const curStock = pMatch ? Number(pMatch.stock) || 0 : 0;
              const hasTarget = d.targetStock !== undefined && d.targetStock !== null && d.targetStock !== "" && !(Number(d.targetStock) === 0 && Number(d.stockDelta) !== 0);
              const nextStock = hasTarget ? Math.max(0, Math.round(Number(d.targetStock))) : Math.max(0, Math.round(curStock + (Number(d.stockDelta) || 0)));
              return h("div", { style: { marginTop: 6, padding: "8px 9px", borderRadius: 8, background: pMatch ? "#F3F7F6" : "#FFFBEB", border: `1px solid ${pMatch ? "#CBD9D6" : "#FCD34D"}`, fontSize: 12, color: "#123D3B", display: "flex", flexDirection: "column", gap: 5 } },
                h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 } },
                  h("strong", null, pMatch ? pMatch.name : (d.productName || d.productQuery || "Produk belum cocok")),
                  pMatch
                    ? h("span", { className: "notranslate", translate: "no", style: { fontWeight: 800, color: d.status === "pending" ? (nextStock >= curStock ? "#15803D" : "#B91C1C") : "#0F766E" } }, d.status === "pending" ? `${curStock} → ${nextStock} pcs` : `Kini: ${curStock} pcs`)
                    : h("span", { style: { fontSize: 10, fontWeight: 800, color: "#9A3412" } }, "Pilih produk"),
                ),
                d.status === "pending" && !pMatch && stRes.candidates.length > 0
                  ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 4 } },
                      stRes.candidates.map((c) =>
                        h("button", {
                          key: c.product.id,
                          type: "button",
                          onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, productId: c.product.id, productName: c.product.name, manualConfirmed: true })),
                          style: { padding: "4px 8px", borderRadius: 6, border: "1px solid #1F5E5B", background: "#fff", color: "#123D3B", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                        }, `${c.product.name} (stok ${c.product.stock ?? 0})`),
                      ),
                    )
                  : null,
                d.status === "pending"
                  ? (() => {
                      const autoLoss = /\b(rusak|pecah|bocor|busuk|basi|hilang|kedaluwarsa|kadaluarsa|expired|exp|sobek|hancur|tumpah|susut|cacat)\b/i.test(String(d.note || ""));
                      const lossOn = d.isLoss === true ? true : d.isLoss === false ? false : autoLoss;
                      const diffLoss = nextStock < curStock && pMatch ? Math.round((curStock - nextStock) * (Number(pMatch.hpp) || 0)) : 0;
                      return h("div", { style: { display: "flex", flexDirection: "column", gap: 5 } },
                        h("div", { style: { display: "grid", gridTemplateColumns: "92px 1fr", gap: 6 } },
                          h("input", {
                            type: "number",
                            min: 0,
                            inputMode: "numeric",
                            value: nextStock,
                            onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, targetStock: Math.max(0, Math.round(Number(e.target.value) || 0)), stockDelta: null })),
                            style: { ...inputMini, textAlign: "center", fontWeight: 700 },
                          }),
                          h("input", {
                            type: "text",
                            value: d.note || "",
                            placeholder: "Alasan (opname / rusak)",
                            onChange: (e) => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, note: e.target.value })),
                            style: { ...inputMini },
                          }),
                        ),
                        nextStock < curStock
                          ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" } },
                              h("button", {
                                type: "button",
                                onClick: () => patchDraft(msg.id, d.idx, (cur) => ({ ...cur, isLoss: !lossOn })),
                                style: {
                                  padding: "4px 8px", borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: "pointer",
                                  border: `1px solid ${lossOn ? "#DC2626" : "#CBD9D6"}`,
                                  background: lossOn ? "#FEF2F2" : "#fff",
                                  color: lossOn ? "#991B1B" : "#4B6361",
                                },
                              }, lossOn ? "Jenis: Barang Rusak / Susut" : "Jenis: Koreksi Opname"),
                              lossOn && diffLoss > 0
                                ? h("span", { className: "notranslate", translate: "no", style: { fontSize: 11, fontWeight: 700, color: "#991B1B" } }, `Rugi HPP ${fmtRp(diffLoss)}`)
                                : null,
                            )
                          : null,
                      );
                    })()
                  : (d.note ? h("div", { style: { fontSize: 11, color: "#4B6361" } }, d.note) : null),
              );
            })()
          : null,
        (d.cashBreakdown || d.digitalBreakdown) ? h("div", { style: { fontSize: 11.5, color: "#4B6361", marginTop: 3 } },
          [d.cashBreakdown ? `Tunai: ${d.cashBreakdown}` : "", d.digitalBreakdown ? `Digital: ${d.digitalBreakdown}` : ""].filter(Boolean).join(" • "),
        ) : null,
        showPriceJump.length > 0 && d.status === "pending" && !isBatch ? h("div", { style: { marginTop: 6, padding: "6px 8px", borderRadius: 8, background: "#FEF3C7", fontSize: 11.5, color: "#92400E" } },
          showPriceJump.map((it, k) => {
            const p = matchProduct(it.productName || it.spokenName, it.productId, productsList, aliases);
            const pct = Math.round(((it.unitCost - p.hpp) / p.hpp) * 100);
            const checked = Boolean((priceUpdates[msg.id] || {})[it.idx]);
            return h("label", { key: k, style: { display: "flex", alignItems: "center", gap: 6, cursor: "pointer", marginTop: k ? 4 : 0 } },
              h("input", {
                type: "checkbox",
                checked,
                onChange: (e) => setPriceUpdates((prev) => ({
                  ...prev,
                  [msg.id]: { ...(prev[msg.id] || {}), [it.idx]: e.target.checked },
                })),
              }),
              `Harga beli ${p.name} naik +${pct}% (${fmtRp(p.hpp)} → ${fmtRp(it.unitCost)}). Ikut naikkan harga jual?`,
            );
          }),
        ) : null,
        d.resultMsg ? h("div", { style: { fontSize: 11.5, color: "#166534", fontWeight: 700, marginTop: 6 } }, d.resultMsg) : null,
        d.status === "pending"
          ? h("div", { style: { display: "flex", gap: 6, marginTop: 8 } },
              d.locked
                ? h("button", {
                    type: "button",
                    onClick: () => api.requestBosUnlock && api.requestBosUnlock(),
                    style: { flex: 1, padding: "7px 10px", borderRadius: 8, border: "none", background: "#D97706", color: "#fff", fontSize: 12.5, fontWeight: 700, cursor: "pointer" },
                  }, "Buka Mode Bos (PIN)")
                : (() => {
                    const isItemSafetyDraft = d.type === "record_pribadi" || d.type === "add_to_cart";
                    const itemSafety = isItemSafetyDraft ? evaluateActionItemsSafety(d.items || [], productsList, aliases) : null;
                    const stockBlocked = d.type === "adjust_stock" && resolveSpokenProduct(d.productQuery || d.productName || "", d.productId, d.productName, 0, productsList, aliases, Boolean(d.manualConfirmed)).status !== "matched";
                    const blockedByVerify = (itemSafety && !itemSafety.allSafe) || stockBlocked;
                    const isSaving = Boolean(savingDraftKeys[`${msg.id}:${d.idx}`]);
                    const btnLabel = isSaving
                      ? "Menyimpan..."
                      : blockedByVerify
                        ? (stockBlocked ? "Pilih produk dulu" : `Cek barang dulu (${itemSafety.unresolvedRows || 1})`)
                        : d.type === "add_to_cart"
                          ? "Masukkan Keranjang"
                          : isBatch
                            ? `Simpan Semua (${batchNorm.length} item)`
                            : "Simpan";
                    return h("button", {
                      type: "button",
                      disabled: isSaving || blockedByVerify,
                      onClick: () => confirmDraft(msg.id, d.idx),
                      style: {
                        flex: 1,
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "none",
                        background: isSaving ? "#64748B" : blockedByVerify ? "#94A3B8" : "#1F5E5B",
                        color: "#fff",
                        fontSize: 12.5,
                        fontWeight: 800,
                        cursor: isSaving || blockedByVerify ? "not-allowed" : "pointer",
                        opacity: isSaving ? 0.85 : 1,
                      },
                    }, btnLabel);
                  })(),
              h("button", {
                type: "button",
                disabled: Boolean(savingDraftKeys[`${msg.id}:${d.idx}`]),
                onClick: () => cancelDraft(msg.id, d.idx),
                style: { padding: "8px 12px", borderRadius: 8, border: "1px solid #D6E2DF", background: "#fff", color: "#4B6361", fontSize: 12.5, fontWeight: 600, cursor: savingDraftKeys[`${msg.id}:${d.idx}`] ? "not-allowed" : "pointer", opacity: savingDraftKeys[`${msg.id}:${d.idx}`] ? 0.5 : 1 },
              }, "Batal"),
            )
          : null,
      );
    };

    return h(
      React.Fragment,
      null,
      // Undo toast (10s) — positioned safely below header when drawer is closed, or cleanly above composer when drawer is open
      undoToast && !open
        ? h("div", {
            className: "aw-ai-slide",
            style: {
              position: "fixed",
              bottom: orbPos.bottom + 72,
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 320,
              background: "#123D3B",
              color: "#fff",
              borderRadius: 999,
              padding: "8px 14px",
              display: "flex",
              alignItems: "center",
              gap: 10,
              fontSize: 12.5,
              fontWeight: 600,
              boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
              maxWidth: "92vw",
            },
          },
            h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, undoToast.label),
            h("button", {
              type: "button",
              onClick: () => {
                const found = auditLog.find((x) => x.id === undoToast.logId);
                if (found) undoLogEntry(found);
              },
              style: { background: "#F59E0B", color: "#1E2A2A", border: "none", borderRadius: 999, padding: "4px 10px", fontSize: 11.5, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
            }, "Urungkan"),
          )
        : null,

      // Floating Animated Orb (when drawer closed)
      !open
        ? h("button", {
            type: "button",
            "data-testid": "ai-assistant-orb",
            "aria-label": "Buka Asisten AI Kasir",
            onPointerDown: onOrbPointerDown,
            className: orbState === "idle" ? "aw-ai-orb-idle" : "",
            style: {
              position: "fixed",
              right: orbPos.right,
              bottom: orbPos.bottom,
              width: 60,
              height: 60,
              borderRadius: "50%",
              border: "2px solid #FFFFFF",
              background: "linear-gradient(145deg, #1F5E5B 0%, #0E3835 100%)",
              boxShadow: "0 8px 24px rgba(18,61,59,0.42)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "grab",
              zIndex: 280,
              padding: 0,
              touchAction: "none",
            },
          },
            orbState === "listening"
              ? h("span", { className: "aw-ai-pulse", style: { position: "absolute", inset: -4, borderRadius: "50%", border: "2px solid #22C55E", pointerEvents: "none" } })
              : null,
            h(RobotAvatar, { state: orbState, size: 42 }),
            tgStatus.pendingActionsCount > 0
              ? h("span", {
                  style: {
                    position: "absolute", top: -2, right: -2, minWidth: 19, height: 19, borderRadius: 999,
                    background: "#DC2626", color: "#fff", fontSize: 10.5, fontWeight: 800,
                    display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px", border: "2px solid #fff",
                  },
                }, tgStatus.pendingActionsCount)
              : null,
          )
        : null,

      // Assistant Drawer Panel
      open
        ? h("div", {
            "data-testid": "ai-assistant-drawer",
            className: "aw-ai-slide notranslate",
            translate: "no",
            style: {
              position: "fixed",
              right: isNarrow ? 0 : 18,
              left: isNarrow ? 0 : "auto",
              bottom: isNarrow ? 0 : 18,
              width: isNarrow ? "100%" : 410,
              height: isNarrow ? "86vh" : 610,
              maxHeight: isNarrow ? "86vh" : "calc(100vh - 36px)",
              background: "#F5F6F1",
              borderRadius: isNarrow ? "20px 20px 0 0" : 20,
              boxShadow: "0 16px 48px rgba(0,0,0,0.3)",
              border: isNarrow ? "none" : "1px solid #CFDAD7",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              zIndex: 310,
            },
          },
            // Header
            h("div", {
              style: {
                background: "linear-gradient(135deg, #1F5E5B 0%, #123D3B 100%)",
                color: "#fff",
                padding: "11px 14px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexShrink: 0,
              },
            },
              h(RobotAvatar, { state: orbState, size: 36 }),
              h("div", { style: { flex: 1, minWidth: 0 } },
                h("div", { style: { fontWeight: 800, fontSize: 15, lineHeight: 1.15 } }, "Asisten AW Store"),
                h("div", { style: { fontSize: 11, opacity: 0.88, marginTop: 2, display: "flex", alignItems: "center", gap: 6 } },
                  h("span", null, isBos ? "Mode Bos (Akses Penuh)" : "Mode Karyawan"),
                  !online ? h("span", { style: { background: "#DC2626", padding: "1px 6px", borderRadius: 99, fontWeight: 700 } }, "Offline") : null,
                ),
              ),
              h("button", {
                type: "button",
                onClick: cycleTtsMode,
                "aria-label": "Ganti mode suara balasan",
                title: ttsMode === "natural" ? "Suara Natural aktif (klik untuk Suara HP / Hening)" : ttsMode === "device" ? "Suara HP aktif (klik untuk Hening)" : "Suara balasan hening (klik untuk aktifkan)",
                style: {
                  border: "1px solid rgba(255,255,255,0.28)",
                  background: ttsMode === "off" ? "rgba(0,0,0,0.26)" : ttsMode === "device" ? "rgba(245,158,11,0.32)" : "rgba(255,255,255,0.18)",
                  color: "#fff",
                  borderRadius: 8,
                  padding: "5px 8px",
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                },
              }, ttsMode === "natural" ? "Suara" : ttsMode === "device" ? "Suara HP" : "Hening"),
              h("button", {
                type: "button",
                onClick: () => { stopSpeech(); if (recording) finishRecording(true); setAttachMenuOpen(false); setOpen(false); },
                "aria-label": "Tutup asisten",
                style: { border: "none", background: "rgba(255,255,255,0.14)", color: "#fff", borderRadius: "50%", width: 32, height: 32, fontSize: 16, fontWeight: 700, cursor: "pointer" },
              }, "×"),
            ),

            // Sub-tabs + Telegram pull pill (Router moved cleanly into Pengaturan > Bot & AI)
            h("div", { style: { display: "flex", alignItems: "center", gap: 4, padding: "6px 8px", background: "#fff", borderBottom: "1px solid #DCE5E2", flexShrink: 0, overflowX: "auto" } },
              [["chat", "Obrolan"], ["manager", "Manajer"], ["log", "Riwayat"], ["alias", "Alias"]].map(([id, label]) =>
                h("button", {
                  key: id,
                  type: "button",
                  onClick: () => setSubTab(id),
                  style: {
                    padding: "6px 11px",
                    borderRadius: 8,
                    border: "none",
                    background: subTab === id ? "#E8F3F1" : "transparent",
                    color: subTab === id ? "#1F5E5B" : "#556664",
                    fontSize: 12,
                    fontWeight: subTab === id ? 800 : 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  },
                }, label),
              ),
              tgStatus.connected
                ? h("button", {
                    type: "button",
                    disabled: tgPulling,
                    onClick: pullTelegramInbox,
                    style: {
                      marginLeft: "auto",
                      padding: "5px 9px",
                      borderRadius: 999,
                      border: "none",
                      background: tgStatus.pendingActionsCount > 0 ? "#DC2626" : "#E0F2FE",
                      color: tgStatus.pendingActionsCount > 0 ? "#fff" : "#0369A1",
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: "pointer",
                    },
                  }, tgPulling ? "Sinkron..." : tgStatus.pendingActionsCount > 0 ? `Telegram (${tgStatus.pendingActionsCount})` : "TG Sinkron")
                : null,
            ),

            // Error & TTS quota notice
            errorMsg
              ? h("div", { style: { background: "#FEF2F2", color: "#991B1B", borderBottom: "1px solid #FECACA", padding: "7px 12px", fontSize: 12, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexShrink: 0 } },
                  h("span", null, errorMsg),
                  h("button", { type: "button", onClick: () => setErrorMsg(""), style: { border: "none", background: "none", color: "#991B1B", fontWeight: 800, cursor: "pointer" } }, "×"),
                )
              : null,
            ttsNotice && ttsMode === "natural"
              ? h("div", { style: { background: "#FFFBEB", color: "#92400E", borderBottom: "1px solid #FDE68A", padding: "6px 12px", fontSize: 11.5, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexShrink: 0 } },
                  h("span", null, ttsNotice),
                  h("button", { type: "button", onClick: () => setTtsNotice(""), style: { border: "none", background: "none", color: "#92400E", fontWeight: 800, cursor: "pointer" } }, "×"),
                )
              : null,

            // === TAB: OBROLAN ===
            subTab === "chat"
              ? h(
                  React.Fragment,
                  null,
                  h("div", { className: "aw-ai-scroll", style: { flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 } },
                    messages.length === 0
                      ? h("div", { style: { background: "#fff", borderRadius: 14, padding: 14, border: "1px solid #DCE5E2" } },
                          h("div", { style: { fontWeight: 800, fontSize: 14, color: "#123D3B", marginBottom: 4 } }, "Halo! Mau dibantu apa hari ini?"),
                          h("div", { style: { fontSize: 12.5, color: "#4B6361", lineHeight: 1.5, marginBottom: 10 } },
                            "Tekan mic lalu ngomong santai, contoh: \"Ada yang beli Kiko 1, Sukomal 2, mie goreng 3\", \"Putri ambil es krim 1\", atau foto nota belanja stok.",
                          ),
                          h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 } },
                            [
                              ["Rekap hari ini", "Tampilkan rekap penjualan toko hari ini"],
                              ["Stok menipis", "Barang apa saja yang stoknya menipis?"],
                              ["Cek saldo", "Berapa saldo semua dompet sekarang?"],
                            ].map(([label, prompt]) =>
                              h("button", {
                                key: label,
                                type: "button",
                                onClick: () => sendCommand({ text: prompt }),
                                style: { padding: "6px 10px", borderRadius: 999, border: "1px solid #CBD9D6", background: "#F0F6F5", color: "#1F5E5B", fontSize: 12, fontWeight: 700, cursor: "pointer" },
                              }, label),
                            ),
                            h("button", {
                              type: "button",
                              onClick: () => galleryInputRef.current && galleryInputRef.current.click(),
                              style: { padding: "6px 10px", borderRadius: 999, border: "1px solid #F59E0B", background: "#FFFBEB", color: "#92400E", fontSize: 12, fontWeight: 700, cursor: "pointer" },
                            }, "Galeri / Foto Nota"),
                          ),
                        )
                      : null,

                    messages.map((m) =>
                      m.role === "user"
                        ? h("div", { key: m.id, style: { alignSelf: "flex-end", maxWidth: "85%", background: "#1F5E5B", color: "#fff", borderRadius: "14px 14px 4px 14px", padding: "8px 12px", fontSize: 13, lineHeight: 1.45 } },
                            (m.imageUrls && m.imageUrls.length > 0)
                              ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 6 } },
                                  m.imageUrls.map((u, k) =>
                                    h("img", { key: k, src: u, alt: "Lampiran", style: { width: m.imageUrls.length === 1 ? "100%" : 72, height: m.imageUrls.length === 1 ? "auto" : 72, maxHeight: m.imageUrls.length === 1 ? 220 : 72, objectFit: m.imageUrls.length === 1 ? "contain" : "cover", background: m.imageUrls.length === 1 ? "rgba(0,0,0,0.22)" : "transparent", borderRadius: 8 } }),
                                  ),
                                )
                              : m.imageUrl
                                ? h("img", { src: m.imageUrl, alt: "Foto", style: { width: "100%", maxHeight: 220, objectFit: "contain", background: "rgba(0,0,0,0.22)", borderRadius: 8, marginBottom: 6 } })
                                : null,
                            m.hasAudio ? h("span", { style: { fontSize: 10.5, background: "rgba(255,255,255,0.2)", padding: "1px 6px", borderRadius: 99, marginRight: 6, fontWeight: 700 } }, "SUARA") : null,
                            m.text,
                          )
                        : h("div", { key: m.id, style: { alignSelf: "flex-start", maxWidth: "95%", width: ((m.drafts && m.drafts.length) || (m.infoCards && m.infoCards.length)) ? "95%" : "auto", background: "#fff", color: "#1E2A2A", border: "1px solid #DCE5E2", borderRadius: "14px 14px 14px 4px", padding: "10px 12px", fontSize: 13, lineHeight: 1.45 } },
                            (m.infoCards && m.infoCards.length > 0)
                              ? m.infoCards.map((card, ci) => {
                                  const badgeStyle = (tone) => {
                                    if (tone === "danger") return { background: "#FEE2E2", color: "#B91C1C" };
                                    if (tone === "warn") return { background: "#FEF3C7", color: "#92400E" };
                                    if (tone === "ok") return { background: "#DCFCE7", color: "#166534" };
                                    return { background: "#E8F3F1", color: "#1F5E5B" };
                                  };
                                  const renderRow = (r, ri, isLast) => h("div", {
                                    key: ri,
                                    style: {
                                      display: "flex",
                                      justifyContent: "space-between",
                                      alignItems: r.sub ? "flex-start" : "center",
                                      gap: 10,
                                      padding: "7px 0",
                                      borderBottom: isLast ? "none" : "1px solid #EDF2F0",
                                    },
                                  },
                                    h("div", { style: { minWidth: 0, flex: 1 } },
                                      h("div", { style: { fontSize: 12.5, fontWeight: 600, color: "#1E2A2A", lineHeight: 1.3 } }, r.label),
                                      r.sub ? h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 2 } }, r.sub) : null,
                                    ),
                                    r.value
                                      ? (r.tone === "danger" || r.tone === "warn" || r.tone === "ok") && card.kind !== "wallets"
                                        ? h("span", { style: { ...badgeStyle(r.tone), padding: "2px 8px", borderRadius: 999, fontSize: 11, fontWeight: 800, whiteSpace: "nowrap", flexShrink: 0 } }, r.value)
                                        : h("span", { className: "notranslate", translate: "no", style: { fontSize: 12.5, fontWeight: 800, color: r.tone === "danger" ? "#B91C1C" : "#123D3B", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", flexShrink: 0 } }, r.value)
                                      : null,
                                  );
                                  return h("div", { key: ci, style: { marginTop: ci > 0 ? 10 : 0 } },
                                    // Header
                                    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, paddingBottom: 7, borderBottom: "1px solid #DCE5E2" } },
                                      h("div", null,
                                        h("div", { style: { fontSize: 13.5, fontWeight: 800, color: "#123D3B" } }, card.title),
                                        card.subtitle ? h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 1 } }, card.subtitle) : null,
                                      ),
                                      card.badge ? h("span", { className: "notranslate", translate: "no", style: { background: "#E8F3F1", color: "#1F5E5B", padding: "3px 9px", borderRadius: 999, fontSize: 11.5, fontWeight: 800, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" } }, card.badge) : null,
                                    ),
                                    // Single-wallet highlight total
                                    card.total
                                      ? h("div", { className: "notranslate", translate: "no", style: { fontSize: 22, fontWeight: 800, color: card.totalNeg ? "#B91C1C" : "#123D3B", marginTop: 8, fontVariantNumeric: "tabular-nums" } }, card.total)
                                      : null,
                                    // Simple OK message
                                    card.message ? h("div", { style: { fontSize: 12.5, color: "#334745", marginTop: 6 } }, card.message) : null,
                                    // KPI 2x2 grid
                                    Array.isArray(card.kpis) && card.kpis.length > 0
                                      ? h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 8 } },
                                          card.kpis.map((kp, ki) =>
                                            h("div", { key: ki, style: { background: "#F4F8F7", border: "1px solid #E3ECE9", borderRadius: 9, padding: "7px 9px" } },
                                              h("div", { style: { fontSize: 10.5, color: "#64748B", fontWeight: 600 } }, kp.label),
                                              h("div", { className: "notranslate", translate: "no", style: { fontSize: 12.5, fontWeight: 800, color: kp.neg ? "#B91C1C" : "#123D3B", marginTop: 2, fontVariantNumeric: "tabular-nums" } }, kp.value),
                                            ),
                                          ),
                                        )
                                      : null,
                                    // Sections (e.g. Masuk dalam Total / Di luar Total)
                                    Array.isArray(card.sections)
                                      ? card.sections.map((sec, si) =>
                                          h("div", { key: si, style: { marginTop: 9 } },
                                            h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10.5, fontWeight: 800, color: "#64748B", textTransform: "uppercase", letterSpacing: 0.35, paddingBottom: 3, borderBottom: "1px solid #E3ECE9" } },
                                              h("span", null, sec.heading),
                                              sec.right ? h("span", { className: "notranslate", translate: "no", style: { color: "#123D3B", fontVariantNumeric: "tabular-nums" } }, sec.right) : null,
                                            ),
                                            (sec.rows || []).map((r, ri) => renderRow(r, ri, ri === sec.rows.length - 1)),
                                          ),
                                        )
                                      : null,
                                    // Flat rows
                                    Array.isArray(card.rows) && card.rows.length > 0
                                      ? h("div", { style: { marginTop: 4 } },
                                          card.rows.map((r, ri) => renderRow(r, ri, ri === card.rows.length - 1)),
                                        )
                                      : null,
                                  );
                                })
                              : (() => {
                                  const raw = String(m.text || "");
                                  const parts = raw.split(/\r?\n|\s+•\s+/).map((s) => s.trim()).filter(Boolean);
                                  if (parts.length <= 1) return h("div", null, raw);
                                  return h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
                                    parts.map((ln, li) =>
                                      h("div", { key: li, style: { fontSize: 12.5, lineHeight: 1.4, fontWeight: li === 0 && ln.endsWith(":") ? 700 : 400 } },
                                        ln.startsWith("•") ? ln : (li > 0 && raw.includes("•") ? `• ${ln}` : ln),
                                      ),
                                    ),
                                  );
                                })(),
                            m.clarifyQuestion
                              ? h("div", { style: { marginTop: 6, fontSize: 12, background: "#FFFBEB", color: "#92400E", padding: "6px 8px", borderRadius: 8 } }, m.clarifyQuestion)
                              : null,
                            (m.autoResults || []).filter((r) => r.type !== "check_info").map((r, i) =>
                              h("div", { key: i, style: { marginTop: 6, padding: "6px 9px", borderRadius: 8, background: r.ok ? "#F0FDF4" : "#FEF2F2", color: r.ok ? "#166534" : "#991B1B", fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 } },
                                h("span", null, r.message),
                                r.logId ? h("button", {
                                  type: "button",
                                  onClick: () => {
                                    const found = auditLog.find((x) => x.id === r.logId);
                                    if (found) undoLogEntry(found);
                                  },
                                  style: { border: "none", background: "#DCFCE7", color: "#166534", borderRadius: 6, padding: "2px 7px", fontSize: 11, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
                                }, "Urungkan") : null,
                              ),
                            ),
                            (m.drafts || []).map((d) => renderDraftCard(m, d)),
                            h("div", { style: { marginTop: 6, fontSize: 10.5, color: "#64748B", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
                              m.metaProvider ? h("span", { className: "notranslate", translate: "no", style: { background: "#F1F5F4", color: "#1F5E5B", padding: "1px 6px", borderRadius: 99, fontWeight: 700 } }, m.metaProvider) : null,
                              m.metaLatencyMs > 0 ? h("span", { className: "notranslate", translate: "no" }, `${(m.metaLatencyMs / 1000).toFixed(1)} dtk`) : null,
                              h("button", {
                                type: "button",
                                onClick: () => speakReply(m.text, ttsMode === "off" ? "natural" : ttsMode),
                                style: { marginLeft: "auto", border: "1px solid #DCE5E2", background: "#F8FAF9", color: "#1F5E5B", borderRadius: 99, padding: "2px 7px", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                              }, "Dengar"),
                            ),
                            (m.drafts || []).filter((d) => d.status === "pending" && !d.locked).length > 1
                              ? h("button", {
                                  type: "button",
                                  onClick: () => confirmAllDrafts(m.id),
                                  style: { marginTop: 8, width: "100%", padding: "8px 10px", borderRadius: 10, border: "none", background: "#123D3B", color: "#fff", fontSize: 12.5, fontWeight: 800, cursor: "pointer" },
                                }, `Simpan Semua (${m.drafts.filter((d) => d.status === "pending" && !d.locked).length})`)
                              : null,
                          ),
                    ),

                    orbState === "thinking"
                      ? h("div", { style: { alignSelf: "flex-start", background: "#fff", border: "1px solid #DCE5E2", borderRadius: 12, padding: "8px 10px", fontSize: 12.5, color: "#4B6361", display: "flex", alignItems: "center", gap: 8 } },
                          h(RobotAvatar, { state: "thinking", size: 22 }),
                          h("span", null, thinkingLabel),
                          h("button", {
                            type: "button",
                            onClick: cancelPendingCommand,
                            style: { marginLeft: 4, border: "1px solid #FECACA", background: "#FEF2F2", color: "#991B1B", borderRadius: 6, padding: "2px 7px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                          }, "Batal"),
                        )
                      : null,
                    h("div", { ref: scrollEndRef }),
                  ),

                  // Inline Undo banner inside drawer (never overlaps the app header!)
                  undoToast && open
                    ? h("div", {
                        style: {
                          margin: "0 10px 6px",
                          padding: "7px 11px",
                          borderRadius: 10,
                          background: "#123D3B",
                          color: "#fff",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          fontSize: 12,
                          fontWeight: 600,
                          flexShrink: 0,
                        },
                      },
                        h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, undoToast.label),
                        h("button", {
                          type: "button",
                          onClick: () => {
                            const found = auditLog.find((x) => x.id === undoToast.logId);
                            if (found) undoLogEntry(found);
                          },
                          style: { background: "#F59E0B", color: "#1E2A2A", border: "none", borderRadius: 999, padding: "3px 9px", fontSize: 11, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
                        }, "Urungkan"),
                      )
                    : null,

                  // Pending photo/gallery thumbnails (supports up to 4 images)
                  pendingImages.length > 0
                    ? h("div", { style: { padding: "6px 10px", background: "#E8F3F1", display: "flex", alignItems: "center", gap: 8, borderTop: "1px solid #CBD9D6", flexShrink: 0, overflowX: "auto" } },
                        pendingImages.map((im) =>
                          h("div", { key: im.id, style: { position: "relative", flexShrink: 0 } },
                            h("img", { src: im.dataUrl, alt: im.name || "Pratinjau", style: { width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid #9EC0BA", display: "block" } }),
                            h("button", {
                              type: "button",
                              "aria-label": "Hapus gambar",
                              onClick: () => setPendingImages((prev) => prev.filter((x) => x.id !== im.id)),
                              style: { position: "absolute", top: -5, right: -5, width: 18, height: 18, borderRadius: "50%", border: "none", background: "#DC2626", color: "#fff", fontSize: 11, fontWeight: 800, cursor: "pointer", padding: 0, lineHeight: "18px" },
                            }, "×"),
                          ),
                        ),
                        h("span", { style: { fontSize: 11.5, color: "#123D3B", fontWeight: 600, marginLeft: 2 } }, `${pendingImages.length}/4 siap`),
                      )
                    : null,

                  // Hidden file inputs: one for Camera directly, one for Gallery/Files (multiple, no capture!)
                  h("input", {
                    ref: cameraInputRef,
                    type: "file",
                    accept: "image/*",
                    capture: "environment",
                    style: { display: "none" },
                    onChange: (e) => {
                      if (e.target.files) handlePickImages(e.target.files);
                      e.target.value = "";
                    },
                  }),
                  h("input", {
                    ref: galleryInputRef,
                    type: "file",
                    accept: "image/*",
                    multiple: true,
                    style: { display: "none" },
                    onChange: (e) => {
                      if (e.target.files) handlePickImages(e.target.files);
                      e.target.value = "";
                    },
                  }),

                  // Attach choice popover (Camera OR Gallery/File)
                  attachMenuOpen && !recording
                    ? h("div", {
                        "data-testid": "ai-attach-menu",
                        style: {
                          padding: "8px 10px",
                          background: "#FFFFFF",
                          borderTop: "1px solid #DCE5E2",
                          display: "flex",
                          gap: 8,
                          flexShrink: 0,
                        },
                      },
                        h("button", {
                          type: "button",
                          onClick: () => { setAttachMenuOpen(false); if (cameraInputRef.current) cameraInputRef.current.click(); },
                          style: { flex: 1, padding: "9px 10px", borderRadius: 10, border: "1px solid #CBD9D6", background: "#F5F6F1", color: "#123D3B", fontSize: 12.5, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 },
                        },
                          h("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                            h("path", { d: "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" }),
                            h("circle", { cx: 12, cy: 13, r: 4 }),
                          ),
                          "Ambil Foto",
                        ),
                        h("button", {
                          type: "button",
                          onClick: () => { setAttachMenuOpen(false); if (galleryInputRef.current) galleryInputRef.current.click(); },
                          style: { flex: 1, padding: "9px 10px", borderRadius: 10, border: "1px solid #1F5E5B", background: "#E8F3F1", color: "#123D3B", fontSize: 12.5, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 },
                        },
                          h("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                            h("rect", { x: 3, y: 3, width: 18, height: 18, rx: 2, ry: 2 }),
                            h("circle", { cx: 8.5, cy: 8.5, r: 1.5 }),
                            h("polyline", { points: "21 15 16 10 5 21" }),
                          ),
                          "Galeri / File",
                        ),
                      )
                    : null,

                  // Claude-style Composer
                  recording
                    ? h("div", {
                        "data-testid": "ai-listening-bar",
                        style: { padding: "9px 10px", background: "#F0FDF4", borderTop: "1px solid #86EFAC", display: "flex", alignItems: "center", gap: 8, flexShrink: 0 },
                      },
                        h("button", {
                          type: "button",
                          onClick: () => finishRecording(true),
                          style: { height: 40, padding: "0 12px", borderRadius: 10, border: "1px solid #FECACA", background: "#fff", color: "#991B1B", fontSize: 12.5, fontWeight: 700, cursor: "pointer", flexShrink: 0 },
                        }, "Batal"),
                        h("div", { style: { flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 7 } },
                          h("div", { style: { display: "flex", alignItems: "center", gap: 3, flexShrink: 0 } },
                            [0, 1, 2].map((b) =>
                              h("span", { key: b, style: { width: 3.5, height: 14, borderRadius: 99, background: "#16A34A", animation: `awAiWave 0.9s ease-in-out ${b * 0.16}s infinite` } }),
                            ),
                          ),
                          h("span", { style: { fontSize: 12.5, color: "#14532D", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                            inputText.trim() || (voiceMode === "hd" ? "Merekam suara... bicara sampai selesai" : "Mendengarkan... bicara sampai selesai"),
                          ),
                        ),
                        h("button", {
                          type: "button",
                          "data-testid": "ai-send-voice-btn",
                          onClick: () => finishRecording(false),
                          style: { height: 40, padding: "0 14px", borderRadius: 10, border: "none", background: "#1F5E5B", color: "#fff", fontSize: 13, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
                        }, "Kirim"),
                      )
                    : h("div", { style: { padding: "9px 10px", background: "#fff", borderTop: "1px solid #DCE5E2", display: "flex", alignItems: "center", gap: 7, flexShrink: 0 } },
                        h("button", {
                          type: "button",
                          "data-testid": "ai-attach-btn",
                          onClick: () => setAttachMenuOpen((v) => !v),
                          "aria-label": "Lampirkan foto kamera atau galeri",
                          style: { width: 40, height: 40, borderRadius: 10, border: `1px solid ${attachMenuOpen ? "#1F5E5B" : "#CBD9D6"}`, background: attachMenuOpen ? "#E8F3F1" : "#F5F6F1", color: "#1F5E5B", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, padding: 0 },
                        },
                          h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                            h("path", { d: "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" }),
                          ),
                        ),
                        h("input", {
                          type: "text",
                          value: inputText,
                          onChange: (e) => setInputText(e.target.value),
                          onPaste: (e) => {
                            const items = e.clipboardData && e.clipboardData.items;
                            if (!items) return;
                            const pastedFiles = [];
                            for (let i = 0; i < items.length; i++) {
                              if (items[i].type && items[i].type.startsWith("image/")) {
                                const f = items[i].getAsFile();
                                if (f) pastedFiles.push(f);
                              }
                            }
                            if (pastedFiles.length) handlePickImages(pastedFiles);
                          },
                          onKeyDown: (e) => {
                            if (e.key === "Enter" && !e.shiftKey && (inputText.trim() || pendingImages.length > 0)) {
                              e.preventDefault();
                              sendCommand({ text: inputText.trim(), imagesList: pendingImages });
                            }
                          },
                          placeholder: "Ketik perintah / tanya toko...",
                          style: { flex: 1, minWidth: 0, height: 40, padding: "0 11px", borderRadius: 10, border: "1px solid #CBD9D6", fontSize: 13.5, background: "#fff", outline: "none" },
                        }),
                        hasSpeechRecognition()
                          ? h("button", {
                              type: "button",
                              onClick: toggleVoiceMode,
                              title: voiceMode === "fast" ? "Suara Cepat (live teks id-ID)" : "Suara HD (rekam audio -> Gemini)",
                              style: {
                                height: 40,
                                padding: "0 7px",
                                borderRadius: 10,
                                border: "1px solid #CBD9D6",
                                background: voiceMode === "fast" ? "#E8F3F1" : "#FFFBEB",
                                color: voiceMode === "fast" ? "#1F5E5B" : "#92400E",
                                fontSize: 10.5,
                                fontWeight: 800,
                                cursor: "pointer",
                                flexShrink: 0,
                              },
                            }, voiceMode === "fast" ? "Cepat" : "HD")
                          : null,
                        (inputText.trim() || pendingImages.length > 0)
                          ? h("button", {
                              type: "button",
                              onClick: () => sendCommand({ text: inputText.trim(), imagesList: pendingImages }),
                              style: { height: 40, padding: "0 13px", borderRadius: 10, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer", flexShrink: 0 },
                            }, "Kirim")
                          : h("button", {
                              type: "button",
                              "data-testid": "ai-mic-btn",
                              onClick: () => startRecording(),
                              "aria-label": "Bicara ke asisten",
                              style: {
                                height: 40,
                                minWidth: 46,
                                padding: "0 12px",
                                borderRadius: 10,
                                border: "none",
                                background: "#1F5E5B",
                                color: "#fff",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                                flexShrink: 0,
                              },
                            },
                              h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "#FFFFFF", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                                h("path", { d: "M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" }),
                                h("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }),
                                h("line", { x1: 12, y1: 19, x2: 12, y2: 23 }),
                                h("line", { x1: 8, y1: 23, x2: 16, y2: 23 }),
                              ),
                            ),
                      ),
                )
              : null,

            // === TAB: RIWAYAT & UNDO ===
            subTab === "log"
              ? h("div", { className: "aw-ai-scroll", style: { flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 8 } },
                  h("div", { style: { background: "#EEF6F4", border: "1px solid #C9E0DA", borderRadius: 10, padding: "7px 10px", fontSize: 11.5, color: "#123D3B", lineHeight: 1.4 } },
                    "Semua riwayat AI ikut tersimpan otomatis saat Anda menekan ",
                    h("strong", null, "Cadangkan Sekarang"),
                    " di Pengaturan & Data → Data & Backup.",
                  ),
                  // 1-Click Duplicate Cleanup & Log Compaction Tool (Mode Bos)
                  isBos && api.scanAiDuplicates
                    ? h("div", {
                        style: {
                          background: dupScan && dupScan.hasIssues ? "#FEF2F2" : "#F0FDF4",
                          border: `1px solid ${dupScan && dupScan.hasIssues ? "#FECACA" : "#BBF7D0"}`,
                          borderRadius: 12,
                          padding: "10px 11px",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        },
                      },
                        h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 } },
                          h("span", { style: { fontSize: 12, fontWeight: 800, color: dupScan && dupScan.hasIssues ? "#991B1B" : "#166534" } },
                            dupScanning ? "Memindai data duplikat..." : dupScan && dupScan.hasIssues ? "Duplikat AI Terdeteksi" : "Periksa & Rapikan Data AI",
                          ),
                          h("button", {
                            type: "button",
                            disabled: dupScanning || dupCleaning,
                            onClick: runDupScan,
                            style: { border: "1px solid #CBD9D6", background: "#fff", color: "#1F5E5B", borderRadius: 7, padding: "3px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                          }, dupScanning ? "Cek..." : "Pindai Ulang"),
                        ),
                        dupScan && dupScan.hasIssues
                          ? h("div", { style: { fontSize: 11.5, color: "#7F1D1D", lineHeight: 1.4 } },
                              [
                                dupScan.dupKasCount > 0 ? `${dupScan.dupKasCount} kas ganda (${fmtRp(dupScan.dupKasAmount)})` : "",
                                dupScan.dupMirrorCount > 0 ? `${dupScan.dupMirrorCount} mirror Keuangan ganda` : "",
                                dupScan.dupHppCount > 0 ? `${dupScan.dupHppCount} baris HPP ganda` : "",
                                dupScan.dupProductCount > 0 ? `${dupScan.dupProductCount} produk dobel` : "",
                                dupScan.logKb > 60 ? `Log berat (${dupScan.logKb} KB)` : "",
                              ].filter(Boolean).join(" · "),
                              " — 1 catatan asli tetap disimpan.",
                            )
                          : dupScan && !dupScan.hasIssues
                            ? h("div", { style: { fontSize: 11.5, color: "#166534" } }, "Tidak ada catatan Belanja AI ganda. Data kas, Keuangan, dan log ringan.")
                            : null,
                        dupScan && dupScan.hasIssues
                          ? h("button", {
                              type: "button",
                              disabled: dupCleaning,
                              onClick: runDupCleanup,
                              style: {
                                width: "100%",
                                padding: "8px 10px",
                                borderRadius: 8,
                                border: "none",
                                background: dupCleaning ? "#64748B" : "#DC2626",
                                color: "#fff",
                                fontSize: 12,
                                fontWeight: 800,
                                cursor: dupCleaning ? "not-allowed" : "pointer",
                              },
                            }, dupCleaning ? "Membersihkan..." : "Rapikan Duplikat Sekarang (1 Klik)")
                          : null,
                        dupMsg ? h("div", { style: { fontSize: 11.5, color: "#166534", fontWeight: 700, background: "#DCFCE7", padding: "6px 8px", borderRadius: 8 } }, dupMsg) : null,
                      )
                    : null,
                  auditLog.length === 0
                    ? h("div", { style: { textAlign: "center", color: "#6B7280", fontSize: 13, padding: "32px 16px" } }, "Belum ada aktivitas asisten.")
                    : auditLog.map((it) =>
                        h("div", { key: it.id, style: { background: "#fff", borderRadius: 12, border: "1px solid #DCE5E2", padding: "9px 11px", opacity: it.undone ? 0.6 : 1 } },
                          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#6B7280" } },
                            h("span", { style: { fontWeight: 700, color: "#1F5E5B" } }, `${ActionLabel(it.type)} · ${it.actor} (${it.source === "telegram" ? "TG" : "Web"})`),
                            h("span", null, new Date(it.time).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })),
                          ),
                          h("div", { style: { fontSize: 13, fontWeight: 700, color: "#1E2A2A", marginTop: 3 } }, it.summary),
                          it.transcript ? h("div", { style: { fontSize: 11.5, color: "#64748B", marginTop: 2 } }, `"${it.transcript}"`) : null,
                          !it.undone && it.undoData
                            ? h("button", {
                                type: "button",
                                onClick: () => undoLogEntry(it),
                                style: { marginTop: 6, border: "1px solid #F59E0B", background: "#FFFBEB", color: "#92400E", borderRadius: 7, padding: "4px 9px", fontSize: 11.5, fontWeight: 700, cursor: "pointer" },
                              }, "Batalkan (Undo)")
                            : it.undone
                              ? h("div", { style: { marginTop: 4, fontSize: 11, color: "#991B1B", fontWeight: 700 } }, "Sudah dibatalkan")
                              : null,
                        ),
                      ),
                )
              : null,

            // === TAB: KAMUS ALIAS ===
            subTab === "alias"
              ? h("div", { className: "aw-ai-scroll", style: { flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 } },
                  h("div", { style: { background: "#EEF6F4", border: "1px solid #C9E0DA", borderRadius: 10, padding: "7px 10px", fontSize: 11.5, color: "#123D3B", lineHeight: 1.4 } },
                    "Total ",
                    h("strong", null, `${Object.keys(aliases).length} alias`),
                    " tersimpan & ikut dicadangkan penuh lewat ",
                    h("strong", null, "Cadangkan Sekarang"),
                    " di Pengaturan & Data.",
                  ),
                  h("div", { style: { background: "#fff", borderRadius: 12, border: "1px solid #DCE5E2", padding: 11 } },
                    h("div", { style: { fontSize: 12.5, fontWeight: 800, color: "#123D3B", marginBottom: 6 } }, "Tambah Panggilan Toko"),
                    h("input", {
                      value: newAliasPhrase,
                      onChange: (e) => setNewAliasPhrase(e.target.value),
                      placeholder: 'Contoh: "mie goreng" atau "sokomal"',
                      style: { width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12.5, marginBottom: 6 },
                    }),
                    h("select", {
                      value: newAliasProdId,
                      onChange: (e) => setNewAliasProdId(e.target.value),
                      style: { width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12.5, marginBottom: 8 },
                    },
                      h("option", { value: "" }, "-- Pilih produk asli --"),
                      productsList.map((p) => h("option", { key: p.id, value: p.id }, p.name)),
                    ),
                    h("button", {
                      type: "button",
                      onClick: async () => {
                        const ph = norm(newAliasPhrase);
                        if (!ph || !newAliasProdId) return;
                        await persistAliases({ ...aliases, [ph]: newAliasProdId });
                        setNewAliasPhrase("");
                        setNewAliasProdId("");
                      },
                      style: { width: "100%", padding: "8px 12px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 12.5, cursor: "pointer" },
                    }, "Simpan Alias"),
                  ),
                  Object.keys(aliases).length === 0
                    ? h("div", { style: { textAlign: "center", color: "#6B7280", fontSize: 12.5, padding: 16 } }, "Belum ada alias tersimpan. Tambahkan di atas, lewat suara, atau sambungkan barang dari scan nota (otomatis diingat).")
                    : Object.entries(aliases).map(([phrase, pid]) => {
                        const p = productsList.find((x) => x.id === pid);
                        return h("div", { key: phrase, style: { background: "#fff", borderRadius: 10, border: "1px solid #DCE5E2", padding: "8px 11px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 } },
                          h("div", { style: { fontSize: 12.5 } },
                            h("strong", null, `"${phrase}"`),
                            " → ",
                            p ? p.name : pid,
                          ),
                          h("button", {
                            type: "button",
                            onClick: () => {
                              const next = { ...aliases };
                              delete next[phrase];
                              persistAliases(next);
                            },
                            style: { border: "none", background: "#FEE2E2", color: "#991B1B", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                          }, "Hapus"),
                        );
                      }),
                )
              : null,

            // MANAGER TAB (Simplified 3-tab CFO Co-Pilot with pinned composer, voice/file/TTS, & instant cache)
            subTab === "manager"
              ? h(AWManagerPanel, {
                  api,
                  isBos,
                  onRequestOwnerPin: () => api && api.requestOwnerPin && api.requestOwnerPin(),
                  speakReply,
                  voiceMode,
                  onToggleVoiceMode: toggleVoiceMode,
                  providers,
                  routerStrategy,
                  cooldowns,
                  setCooldowns,
                })
              : null,
          )
        : null,
    );
  }

  // ===========================================================================
  // MODE MANAJER: Flexible Cash Breath, Debt & Loan Simulators, AI Strategy Chat
  // ===========================================================================
  function awMgrCalcBreath(snap) {
    const totalCash = Math.round(Number(snap && snap.totalCash) || 0);
    const consignmentDebt = Math.max(0, Math.round(Number(snap && snap.consignmentDebt) || 0));
    const supplierDebt = Math.max(0, Math.round(Number(snap && snap.supplierDebt) || 0));
    const externalDebtTotal = Math.max(0, Math.round(Number(snap && snap.externalDebtTotal) || 0));
    const nearTermExternalDebt = Math.max(0, Math.round(Number(snap && snap.nearTermExternalDebt) || 0));
    const lockedObligations = consignmentDebt + supplierDebt + nearTermExternalDebt;
    const uangNapas = totalCash - lockedObligations;
    const avgDailyOutflow = Math.max(0, Math.round(Number(snap && snap.avgDailyOutflow) || 0));
    const uangNapasMinimal = avgDailyOutflow * 5;
    let status = "aman";
    if (uangNapas < 0) status = "minus";
    else if ((uangNapasMinimal > 0 && uangNapas < uangNapasMinimal) || uangNapas < 300000) status = "tipis";
    return { totalCash, consignmentDebt, supplierDebt, externalDebtTotal, nearTermExternalDebt, lockedObligations, uangNapas, uangNapasMinimal, status };
  }

  function awMgrCalcAllowance(snap) {
    const labaBersih = Math.round(Number(snap && snap.labaBersih30) || 0);
    const hppPrive = Math.max(0, Math.round(Number(snap && snap.hppPrive30) || 0));
    const tarikTunaiPemilik = Math.max(0, Math.round(Number(snap && snap.tarikPemilik30) || 0));
    const jatahAmanTarik = labaBersih - (hppPrive + tarikTunaiPemilik);
    return { labaBersih, hppPrive, tarikTunaiPemilik, jatahAmanTarik, isOverdrawn: jatahAmanTarik < 0 };
  }

  function awMgrCalcRadar(products) {
    const priorityBuy = [];
    const holdBack = [];
    (products || []).forEach((p) => {
      if (!p || p.trackStock === false) return;
      const stock = Math.max(0, Number(p.stock) || 0);
      const hpp = Math.max(0, Number(p.hpp) || 0);
      const sold = Math.max(0, Number(p.qtySoldPeriod) || 0);
      const days = Math.max(1, Number(p.periodDays) || 30);
      const avg = sold / days;
      const minS = p.stokMinimal !== undefined ? Math.max(0, Number(p.stokMinimal)) : 3;
      const daysLeft = avg > 0 ? Math.round((stock / avg) * 10) / 10 : null;
      const stockVal = Math.round(stock * hpp);
      if (sold > 0 && (stock <= minS || (daysLeft !== null && daysLeft <= 7))) {
        priorityBuy.push({ id: p.id, name: p.name, stock, daysLeft, sold, reason: stock <= 0 ? `Habis! Laku ${sold} pcs/${days} hr` : `Sisa ~${Math.max(1, Math.round(daysLeft || 1))} hr (${sold} laku/${days} hr)` });
      } else if (stock > 0 && ((sold === 0 && stockVal >= 20000) || (daysLeft !== null && daysLeft >= 45 && stockVal >= 30000))) {
        holdBack.push({ id: p.id, name: p.name, stock, stockVal, reason: sold === 0 ? `Belum laku ${days} hr (${stock} pcs)` : `Stok cukup ~${Math.round(daysLeft || 45)} hr` });
      }
    });
    priorityBuy.sort((a, b) => (a.daysLeft || 0) - (b.daysLeft || 0) || b.sold - a.sold);
    holdBack.sort((a, b) => b.stockVal - a.stockVal);
    return { priorityBuy: priorityBuy.slice(0, 5), holdBack: holdBack.slice(0, 5) };
  }

  function awMgrSimWithdrawal(amount, breath, allowance) {
    const amt = Math.max(0, Math.round(Number(amount) || 0));
    const sisaCash = breath.totalCash - amt;
    const sisaNapas = breath.uangNapas - amt;
    const availProfit = Math.max(0, allowance.jatahAmanTarik);
    const coveredByProfit = Math.min(amt, availProfit);
    const dipsIntoCapital = Math.max(0, amt - availProfit);
    let status = "aman";
    let headline = "Aman diambil dari jatah profit";
    let advice = "Uang napas toko masih cukup untuk operasional harian & kewajiban terdekat.";
    if (sisaCash < 0 || sisaNapas < 0) {
      status = "kritis";
      headline = sisaCash < 0 ? "Kas fisik tidak mencukupi" : "Uang napas jadi minus (menyentuh titipan/utang dekat)";
      advice = "Jika memang mendesak ditagih, pertimbangkan cicil sebagian dulu atau tahan kulakan barang lambat laku.";
    } else if (dipsIntoCapital > 0 || (breath.uangNapasMinimal > 0 && sisaNapas < breath.uangNapasMinimal)) {
      status = "hati_hati";
      headline = dipsIntoCapital > 0 ? "Boleh diambil, tapi sebagian memakai modal toko" : "Boleh diambil, tapi uang napas jadi tipis";
      advice = "Setelah pengambilan ini, lindungi stok cepat laku dulu dan tunda belanja barang baru sampai profit menutupinya.";
    }
    return { amt, sisaCash, sisaNapas, coveredByProfit, dipsIntoCapital, status, headline, advice };
  }

  function awMgrSimLoan(principal, ratePct, mode, tenor, totalCash, avgProfit) {
    const p = Math.max(0, Math.round(Number(principal) || 0));
    const t = Math.max(1, Math.round(Number(tenor) || 1));
    const r = Math.max(0, Number(ratePct) || 0);
    const totalBayar = mode === "flat_total"
      ? Math.round(p + (p * r) / 100)
      : Math.round(p + ((p * r) / 100) * t);
    const totalBunga = Math.max(0, totalBayar - p);
    const cicilan = Math.round(totalBayar / t);
    const newCash = Math.round(Number(totalCash) || 0) + p;
    const prof = Math.round(Number(avgProfit) || 0);
    const ratio = prof > 0 ? Math.round((cicilan / prof) * 100) : (cicilan > 0 ? 999 : 0);
    let verdict = "aman";
    let headline = "Cicilan masih dalam batas aman";
    let advice = "Rasio cicilan di bawah 30% laba bersih rata-rata. Gunakan modal khusus untuk stok cepat muter.";
    if (prof <= 0 || ratio > 60) {
      verdict = "bahaya";
      headline = prof <= 0 ? "Berisiko tinggi: laba bersih belum positif" : "Berisiko tinggi: cicilan >60% laba bersih";
      advice = "Walau kas toko langsung bertambah, cicilan berisiko mencekik putaran stok bulan depan. Kecilkan nominal atau perpanjang tenor.";
    } else if (ratio > 30) {
      verdict = "berat";
      headline = "Cukup berat: cicilan 30–60% laba bersih";
      advice = "Masih bisa jalan bila pinjaman langsung diputar ke barang margin bagus. Jaga cadangan untuk kebutuhan mendadak.";
    }
    return { p, t, totalBunga, totalBayar, cicilan, newCash, ratio, verdict, headline, advice };
  }

  function awMgrFormatAge(ts) {
    if (!ts) return "";
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 45) return "baru saja";
    const min = Math.round(sec / 60);
    if (min < 60) return `${min} mnt lalu`;
    const hr = Math.round(min / 60);
    return `${hr} jam lalu`;
  }

  function AWManagerPanel({ api, isBos, onRequestOwnerPin, speakReply, voiceMode, onToggleVoiceMode, providers, routerStrategy, cooldowns, setCooldowns }) {
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;
    const [mTab, setMTab] = useState("ringkas"); // "ringkas" | "tanya" | "utang"
    const [simOpen, setSimOpen] = useState(false);

    // Instant 0ms persistent cache (never re-runs 30-day load on tab switches!)
    const readInitialCache = () => {
      if (window.__AW_MGR_CACHE__ && window.__AW_MGR_CACHE__.snap) return window.__AW_MGR_CACHE__;
      const saved = loadStoredJson(MANAGER_CACHE_KEY, null);
      if (saved && saved.snap) {
        window.__AW_MGR_CACHE__ = saved;
        return saved;
      }
      return { snap: null, updatedAt: 0 };
    };
    const [cacheState, setCacheState] = useState(readInitialCache);
    const snap = cacheState.snap;
    const snapUpdatedAt = cacheState.updatedAt;
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState("");

    // Tanya AI state (pinned bottom composer + full voice / photo / file / TTS parity)
    const [chatMsgs, setChatMsgs] = useState(() => loadStoredJson("aw-manager-chat", []));
    const [qText, setQText] = useState("");
    const [qSending, setQSending] = useState(false);
    const [qImg, setQImg] = useState(null);
    const [qFile, setQFile] = useState(null); // { name, kind: "text"|"audio", content/base64, mimeType }
    const [attachOpen, setAttachOpen] = useState(false);
    const [qRecState, setQRecState] = useState("idle"); // "idle" | "listening" | "recording"
    const [qRecText, setQRecText] = useState("");
    const imgRef = useRef(null);
    const fileRef = useRef(null);
    const msgEndRef = useRef(null);
    const qRecRef = useRef(null);
    const qMediaRef = useRef(null);
    const qChunksRef = useRef([]);
    const qStreamRef = useRef(null);
    const qFinalRef = useRef("");
    const qCursorRef = useRef(0);

    // Debt CRUD state
    const [dName, setDName] = useState("");
    const [dRem, setDRem] = useState("");
    const [dCicilan, setDCicilan] = useState("");
    const [dNote, setDNote] = useState("");
    const [dNear, setDNear] = useState(false);
    const [payTargetId, setPayTargetId] = useState(null);
    const [payAmt, setPayAmt] = useState("");
    const [payDeduct, setPayDeduct] = useState(true);
    const [payPocket, setPayPocket] = useState("laci");
    const [debtMsg, setDebtMsg] = useState("");

    // Simulator state (collapsible right inside Ringkas)
    const [simW, setSimW] = useState("1500000");
    const [loanP, setLoanP] = useState("3000000");
    const [loanR, setLoanR] = useState("2");
    const [loanMode, setLoanMode] = useState("flat_monthly");
    const [loanT, setLoanT] = useState("10");

    const loadSnap = useCallback(async (force) => {
      if (!isBos || !api || !api.getManagerSnapshot) return;
      const cur = window.__AW_MGR_CACHE__ || loadStoredJson(MANAGER_CACHE_KEY, null);
      const fresh = cur && cur.snap && cur.updatedAt && (Date.now() - cur.updatedAt < 15 * 60 * 1000);
      if (!force && fresh) {
        setCacheState(cur);
        return;
      }
      setLoading(true);
      setErr("");
      try {
        const res = await api.getManagerSnapshot();
        const next = { snap: res, updatedAt: Date.now() };
        window.__AW_MGR_CACHE__ = next;
        saveStoredJson(MANAGER_CACHE_KEY, next);
        setCacheState(next);
      } catch (e) {
        if (!cur || !cur.snap) setErr(e && e.message ? e.message : "Gagal memuat data manajer.");
      } finally {
        setLoading(false);
      }
    }, [api, isBos]);

    useEffect(() => {
      if (isBos) loadSnap(false);
    }, [isBos, loadSnap]);

    // Auto-scroll messages cleanly inside Tanya AI scroll box (never moves composer!)
    useEffect(() => {
      if (mTab === "tanya" && msgEndRef.current) {
        try { msgEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" }); } catch (e) {}
      }
    }, [chatMsgs, qSending, mTab]);

    // Cleanup any active mic stream on unmount
    useEffect(() => {
      return () => {
        if (qRecRef.current) { try { qRecRef.current.stop(); } catch (e) {} }
        if (qMediaRef.current && qMediaRef.current.state !== "inactive") { try { qMediaRef.current.stop(); } catch (e) {} }
        if (qStreamRef.current) { try { qStreamRef.current.getTracks().forEach((t) => t.stop()); } catch (e) {} }
      };
    }, []);

    const persistChat = (next) => {
      const trimmed = next.slice(-30);
      setChatMsgs(trimmed);
      saveStoredJson("aw-manager-chat", trimmed);
    };

    if (!isBos) {
      return h("div", { style: { flex: 1, padding: 18, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", textAlign: "center", gap: 10, background: "#F5F7F6" } },
        h("div", { style: { fontSize: 15, fontWeight: 800, color: "#123D3B" } }, "Mode Manajer Khusus Bos"),
        h("div", { style: { fontSize: 12.5, color: "#556664", lineHeight: 1.45, maxWidth: 280 } },
          "Ringkasan uang aman, utang, profit 30 hari, dan tanya strategi AI hanya bisa dibuka dengan PIN Pemilik."),
        h("button", {
          type: "button",
          onClick: onRequestOwnerPin,
          style: { marginTop: 4, padding: "10px 18px", borderRadius: 9, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer" },
        }, "Buka Mode Bos (PIN)"),
      );
    }

    const breath = awMgrCalcBreath(snap);
    const allowance = awMgrCalcAllowance(snap);
    const radar = awMgrCalcRadar(snap ? snap.radarProducts : []);
    const simWRes = awMgrSimWithdrawal(Number(String(simW).replace(/\D/g, "")) || 0, breath, allowance);
    const loanRes = awMgrSimLoan(
      Number(String(loanP).replace(/\D/g, "")) || 0,
      Number(String(loanR).replace(",", ".")) || 0,
      loanMode,
      Number(loanT) || 1,
      breath.totalCash,
      allowance.labaBersih,
    );

    const card = { background: "#fff", border: "1px solid #DCE5E2", borderRadius: 11, padding: 12 };
    const miniInp = { width: "100%", boxSizing: "border-box", padding: "8px 9px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12.5, background: "#fff" };

    const buildSnapshotSlim = () => snap ? {
      storeName: snap.storeName,
      periodLabel: snap.periodLabel,
      totalCash: breath.totalCash,
      uangNapas: breath.uangNapas,
      uangNapasMinimal: breath.uangNapasMinimal,
      statusNapas: breath.status,
      consignmentDebt: breath.consignmentDebt,
      supplierDebt: breath.supplierDebt,
      externalDebtTotal: breath.externalDebtTotal,
      externalDebts: (snap.externalDebts || []).map((d) => ({ name: d.name, remaining: d.remaining, cicilan: d.cicilan || 0, nearTerm: !!d.nearTerm, note: d.note || "" })),
      piutangAktif: snap.piutangAktif || 0,
      stockValueTotal: snap.stockValueTotal || 0,
      omzet30: snap.omzet30 || 0,
      hpp30: snap.hpp30 || 0,
      beban30: snap.beban30 || 0,
      susutHpp30: snap.susutHpp30 || 0,
      hppPrive30: snap.hppPrive30 || 0,
      tarikPemilik30: snap.tarikPemilik30 || 0,
      labaBersih30: snap.labaBersih30 || 0,
      jatahAmanTarik: allowance.jatahAmanTarik,
      wajibBeli: radar.priorityBuy.map((x) => `${x.name} (${x.reason})`),
      tahanDulu: radar.holdBack.map((x) => `${x.name} (${x.reason})`),
    } : {};

    const askManager = async (overrideText, audioPayload) => {
      let prompt = String(overrideText !== undefined ? overrideText : qText).trim();
      const filePayload = qFile;
      const imgPayload = qImg;
      if (filePayload && filePayload.kind === "text" && filePayload.content) {
        prompt = [prompt || `Analisa isi file "${filePayload.name}" terhadap kondisi toko saya.`, `Isi file (${filePayload.name}):\n${filePayload.content.slice(0, 3500)}`].join("\n\n");
      }
      const sendAudio = audioPayload || (filePayload && filePayload.kind === "audio" ? { base64: filePayload.base64, mimeType: filePayload.mimeType } : null);
      if (!prompt && !imgPayload && !sendAudio) return;
      if (qSending) return;
      setQSending(true);
      setAttachOpen(false);
      setErr("");
      const userEntry = {
        id: `m_${Date.now()}`,
        role: "user",
        text: prompt || (sendAudio ? "Pesan suara (memproses transkripsi...)" : "Analisa foto/screenshot terlampir terhadap kondisi toko sekarang."),
        hasImg: Boolean(imgPayload),
        fileName: filePayload ? filePayload.name : "",
      };
      const withUser = chatMsgs.concat([userEntry]);
      persistChat(withUser);
      setQText("");
      setQImg(null);
      setQFile(null);

      const snapshotSlim = buildSnapshotSlim();
      const activeChain = orderProviders(providers || DEFAULT_PROVIDERS, cooldowns || {}, routerStrategy, qCursorRef.current);
      if (routerStrategy === "round_robin") qCursorRef.current += 1;
      const chain = sendAudio ? activeChain.filter((p) => p.type === "server") : activeChain;
      const finalChain = chain.length ? chain : DEFAULT_PROVIDERS;

      let replyData = null;
      let lastErr = null;
      for (let i = 0; i < finalChain.length; i++) {
        const prov = finalChain[i];
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), imgPayload || sendAudio ? 24000 : 18000);
        try {
          if (prov.type === "server") {
            const resp = await fetch("/api/assistant/manager", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                text: prompt || (imgPayload ? "Analisa screenshot/foto terlampir terhadap kondisi keuangan toko." : ""),
                audioBase64: sendAudio ? sendAudio.base64 : undefined,
                audioMimeType: sendAudio ? sendAudio.mimeType : undefined,
                history: withUser.slice(-8).map((m) => ({ role: m.role, text: m.text })),
                imageBase64: imgPayload ? imgPayload.base64 : undefined,
                imageMimeType: imgPayload ? imgPayload.mimeType : undefined,
                snapshot: snapshotSlim,
              }),
              signal: ctrl.signal,
            });
            const data = await resp.json().catch(() => ({}));
            clearTimeout(tm);
            if (!resp.ok) {
              const e = new Error(data.error || `HTTP ${resp.status}`);
              e.status = resp.status;
              throw e;
            }
            replyData = { replyText: data.replyText, transcript: data.transcript, provider: data.provider || prov.name };
            break;
          } else {
            const mgrSys = `Kamu adalah Asisten Manajer Keuangan AW Store (Bahasa Indonesia santai, jujur, poin singkat, pakai angka nyata). Data toko: ${JSON.stringify(snapshotSlim).slice(0, 6000)}`;
            const res = await callOpenAiCompatibleProvider(prov, {
              text: prompt || "Analisa foto terlampir terhadap kondisi toko.",
              history: withUser.slice(-8).map((m) => ({ role: m.role, text: m.text })),
              images: imgPayload ? [imgPayload] : [],
              sysPrompt: mgrSys,
              signal: ctrl.signal,
              temperature: 0.35,
            });
            clearTimeout(tm);
            if (!String(res.raw || "").trim()) throw new Error("Jawaban kosong");
            replyData = { replyText: res.raw.trim(), provider: res.provider };
            break;
          }
        } catch (e) {
          clearTimeout(tm);
          lastErr = e;
          const status = Number(e && e.status) || 0;
          if (setCooldowns && (shouldFailoverStatus(status) || (e && e.name === "AbortError"))) {
            setCooldowns((prev) => ({ ...prev, [prov.id]: Date.now() + (e && e.name === "AbortError" ? 20000 : computeCooldownMs(status || 503)) }));
          }
        }
      }

      try {
        if (!replyData) throw lastErr || new Error("Gagal menghubungi Manajer AI.");
        const updatedUserList = replyData.transcript
          ? withUser.map((m) => (m.id === userEntry.id ? { ...m, text: replyData.transcript } : m))
          : withUser;
        persistChat(updatedUserList.concat([{
          id: `a_${Date.now()}`,
          role: "assistant",
          text: replyData.replyText || "Maaf, belum ada jawaban.",
          provider: replyData.provider || "",
        }]));
      } catch (e) {
        setErr(e && e.message ? e.message : "Gagal menghubungi Manajer AI.");
      } finally {
        setQSending(false);
      }
    };

    const stopManagerVoice = (cancel) => {
      if (qRecRef.current) {
        const rec = qRecRef.current;
        qRecRef.current = null;
        if (cancel) qFinalRef.current = "";
        try { rec.stop(); } catch (e) {}
      }
      if (qMediaRef.current && qMediaRef.current.state !== "inactive") {
        qMediaRef.current.__cancel = Boolean(cancel);
        try { qMediaRef.current.stop(); } catch (e) {}
      }
      if (cancel) {
        setQRecState("idle");
        setQRecText("");
      }
    };

    const startManagerVoice = async () => {
      if (qRecState !== "idle") {
        stopManagerVoice(false);
        return;
      }
      setErr("");
      setAttachOpen(false);
      // Fast live Indonesian speech-to-text if browser supports it and user selected "fast"
      if (voiceMode !== "hd" && hasSpeechRecognition()) {
        try {
          const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
          const rec = new SR();
          rec.lang = "id-ID";
          rec.interimResults = true;
          rec.continuous = false;
          qFinalRef.current = "";
          setQRecText("");
          setQRecState("listening");
          qRecRef.current = rec;
          rec.onresult = (ev) => {
            let txt = "";
            for (let i = 0; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
            qFinalRef.current = txt.trim();
            setQRecText(txt.trim());
          };
          rec.onerror = () => {
            setQRecState("idle");
            setQRecText("");
            qRecRef.current = null;
          };
          rec.onend = () => {
            const spoken = qFinalRef.current.trim();
            qFinalRef.current = "";
            setQRecState("idle");
            setQRecText("");
            qRecRef.current = null;
            if (spoken) askManager(spoken);
          };
          rec.start();
          return;
        } catch (e) {
          // Fall back to MediaRecorder HD below
        }
      }
      // HD audio recording -> server Gemini Transcribe
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setErr("Browser ini belum mendukung rekaman mikrofon.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        qStreamRef.current = stream;
        qChunksRef.current = [];
        const mr = new MediaRecorder(stream);
        qMediaRef.current = mr;
        mr.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) qChunksRef.current.push(ev.data); };
        mr.onstop = async () => {
          const cancelled = Boolean(mr.__cancel);
          try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
          qStreamRef.current = null;
          qMediaRef.current = null;
          setQRecState("idle");
          setQRecText("");
          if (cancelled || !qChunksRef.current.length) return;
          const mimeType = mr.mimeType || "audio/webm";
          const blob = new Blob(qChunksRef.current, { type: mimeType });
          const reader = new FileReader();
          reader.onloadend = () => {
            const b64 = String(reader.result || "").replace(/^data:[^;]+;base64,/, "");
            if (b64) askManager("", { base64: b64, mimeType: mimeType.split(";")[0] });
          };
          reader.readAsDataURL(blob);
        };
        mr.start();
        setQRecState("recording");
        setQRecText("Merekam suara...");
      } catch (e) {
        setErr("Izin mikrofon ditolak atau tidak tersedia.");
        setQRecState("idle");
      }
    };

    const addExternalDebt = async () => {
      const rem = Math.round(Number(String(dRem).replace(/\D/g, "")) || 0);
      if (!dName.trim() || rem <= 0) {
        setDebtMsg("Isi nama pinjaman/utang dan sisa nominal dulu.");
        return;
      }
      const next = [
        ...(snap && Array.isArray(snap.externalDebts) ? snap.externalDebts : []),
        {
          id: `debt_${Date.now()}`,
          name: dName.trim(),
          remaining: rem,
          initial: rem,
          cicilan: Math.round(Number(String(dCicilan).replace(/\D/g, "")) || 0),
          note: dNote.trim(),
          nearTerm: dNear,
          history: [],
        },
      ];
      await api.saveExternalDebts(next);
      setDName(""); setDRem(""); setDCicilan(""); setDNote(""); setDNear(false);
      setDebtMsg("Utang berhasil ditambahkan!");
      await loadSnap(true);
    };

    const payExternalDebt = async (debt) => {
      const amt = Math.round(Number(String(payAmt).replace(/\D/g, "")) || 0);
      if (amt <= 0) return;
      try {
        await api.recordExternalDebtPayment({
          debtId: debt.id,
          debtName: debt.name,
          amount: amt,
          deductCash: payDeduct,
          pocket: payPocket,
        });
        setPayTargetId(null); setPayAmt("");
        setDebtMsg(`Cicilan ${debt.name} ${fmtRp(amt)} tercatat!`);
        await loadSnap(true);
      } catch (e) {
        setDebtMsg(e && e.message ? e.message : "Gagal mencatat cicilan.");
      }
    };

    const removeExternalDebt = async (debtId) => {
      const next = (snap && Array.isArray(snap.externalDebts) ? snap.externalDebts : []).filter((d) => d.id !== debtId);
      await api.saveExternalDebts(next);
      setDebtMsg("Catatan utang dihapus.");
      await loadSnap(true);
    };

    const statusBadge = (st) => {
      if (st === "aman") return { bg: "#DCFCE7", color: "#166534", label: "AMAN" };
      if (st === "tipis" || st === "hati_hati" || st === "berat") return { bg: "#FEF3C7", color: "#92400E", label: st === "berat" ? "BERAT" : "HATI-HATI" };
      return { bg: "#FEE2E2", color: "#991B1B", label: st === "bahaya" ? "BAHAYA" : "MINUS" };
    };
    const bNapas = statusBadge(breath.status);

    const tabGuide = mTab === "ringkas"
      ? "Cek uang aman, profit 30 hari, & tes ambil uang / pinjaman."
      : mTab === "tanya"
        ? "Tanya strategi pakai suara, teks, foto pinjaman, atau file."
        : "Catat utang luar & bayar cicilan biar sisa utang rapi.";

    return h("div", { style: { flex: 1, display: "flex", flexDirection: "column", minHeight: 0, overflow: "hidden", background: "#F5F7F6" } },
      // Simplified 3-tab sub-nav + 1-line friendly helper
      h("div", { style: { padding: "8px 10px 7px", background: "#EEF3F1", borderBottom: "1px solid #DCE5E2", flexShrink: 0 } },
        h("div", { style: { display: "flex", gap: 5 } },
          [["ringkas", "Ringkas"], ["tanya", "Tanya AI"], ["utang", "Utang"]].map(([id, label]) =>
            h("button", {
              key: id,
              type: "button",
              onClick: () => setMTab(id),
              style: {
                flex: 1, padding: "7px 8px", borderRadius: 8, fontSize: 12.5, fontWeight: mTab === id ? 800 : 600, cursor: "pointer",
                border: `1px solid ${mTab === id ? "#1F5E5B" : "#CBD9D6"}`,
                background: mTab === id ? "#1F5E5B" : "#fff",
                color: mTab === id ? "#fff" : "#334155",
              },
            }, label),
          ),
        ),
        h("div", { style: { fontSize: 10.5, color: "#4B6361", marginTop: 5, display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" } },
          h("span", null, tabGuide),
          snapUpdatedAt
            ? h("span", { style: { whiteSpace: "nowrap", color: "#64748B", fontWeight: 600 } }, loading ? "Memperbarui..." : awMgrFormatAge(snapUpdatedAt))
            : null,
        ),
      ),

      err ? h("div", { style: { margin: "6px 10px 0", padding: "7px 10px", borderRadius: 8, background: "#FEF2F2", color: "#991B1B", fontSize: 11.5, fontWeight: 600, flexShrink: 0 } }, err) : null,

      // === TAB 1: RINGKAS (with collapsible Simulasi right inside) ===
      mTab === "ringkas"
        ? h("div", { className: "aw-ai-scroll", style: { flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 10 } },
            loading && !snap ? h("div", { style: { padding: 24, textAlign: "center", fontSize: 12.5, color: "#64748B" } }, "Menghitung kondisi toko 30 hari terakhir...") : null,
            snap
              ? h(React.Fragment, null,
                  // Napas Kas Jujur Card
                  h("div", { style: { ...card, borderColor: breath.status === "minus" ? "#FCA5A5" : breath.status === "tipis" ? "#FCD34D" : "#A7F3D0" } },
                    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 } },
                      h("div", { style: { fontWeight: 800, fontSize: 13.5, color: "#123D3B" } }, "Uang Aman Toko (Napas Kas)"),
                      h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
                        h("span", { style: { fontSize: 10.5, fontWeight: 800, padding: "2px 7px", borderRadius: 6, background: bNapas.bg, color: bNapas.color } }, bNapas.label),
                        h("button", { type: "button", disabled: loading, onClick: () => loadSnap(true), style: { border: "1px solid #CBD9D6", background: "#fff", borderRadius: 6, fontSize: 11, fontWeight: 700, padding: "2px 7px", cursor: "pointer", color: "#1F5E5B" } }, loading ? "..." : "Hitung Ulang"),
                      ),
                    ),
                    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "3px 0" } },
                      h("span", { style: { color: "#4B6361" } }, "Total uang dipegang"),
                      h("strong", { className: "notranslate", translate: "no" }, fmtRp(breath.totalCash)),
                    ),
                    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, padding: "2px 0", color: "#64748B" } },
                      h("span", null, "Titipan (konsinyasi)"),
                      h("span", { className: "notranslate", translate: "no" }, `-${fmtRp(breath.consignmentDebt)}`),
                    ),
                    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, padding: "2px 0", color: "#64748B" } },
                      h("span", null, "Utang supplier aktif"),
                      h("span", { className: "notranslate", translate: "no" }, `-${fmtRp(breath.supplierDebt)}`),
                    ),
                    breath.nearTermExternalDebt > 0
                      ? h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, padding: "2px 0", color: "#9A3412" } },
                          h("span", null, "Utang luar jatuh tempo dekat"),
                          h("span", { className: "notranslate", translate: "no" }, `-${fmtRp(breath.nearTermExternalDebt)}`),
                        )
                      : null,
                    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 6, paddingTop: 6, borderTop: "1px dashed #CBD9D6" } },
                      h("span", { style: { fontWeight: 700, fontSize: 13, color: "#123D3B" } }, "Uang Napas Bebas"),
                      h("strong", { className: "notranslate", translate: "no", style: { fontSize: 16, color: breath.uangNapas >= 0 ? "#15803D" : "#B91C1C" } }, fmtRp(breath.uangNapas)),
                    ),
                    breath.externalDebtTotal > 0
                      ? h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 5 } }, `Catatan: total utang luar yang dipantau ${fmtRp(breath.externalDebtTotal)} (kelola di tab Utang).`)
                      : null,
                  ),

                  // Profit vs Prive & Barang Rusak
                  h("div", { style: card },
                    h("div", { style: { fontWeight: 800, fontSize: 13, color: "#123D3B", marginBottom: 6 } }, "Untung 30 Hari & Jatah Pemilik"),
                    h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 8 } },
                      h("div", { style: { padding: "8px 9px", borderRadius: 8, background: "#E8F3F1" } },
                        h("div", { style: { fontSize: 10.5, color: "#4B6361" } }, "Laba Bersih (30 hr)"),
                        h("div", { className: "notranslate", translate: "no", style: { fontWeight: 800, fontSize: 14, color: allowance.labaBersih >= 0 ? "#123D3B" : "#B91C1C" } }, fmtRp(allowance.labaBersih)),
                      ),
                      h("div", { style: { padding: "8px 9px", borderRadius: 8, background: allowance.isOverdrawn ? "#FEF2F2" : "#FFF8EC" } },
                        h("div", { style: { fontSize: 10.5, color: "#4B6361" } }, allowance.isOverdrawn ? "Modal Terpakai" : "Sisa Jatah Aman"),
                        h("div", { className: "notranslate", translate: "no", style: { fontWeight: 800, fontSize: 14, color: allowance.isOverdrawn ? "#B91C1C" : "#92400E" } }, fmtRp(allowance.jatahAmanTarik)),
                      ),
                    ),
                    h("div", { style: { fontSize: 11.5, color: "#4B6361", display: "flex", flexDirection: "column", gap: 3 } },
                      h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", null, "Ambil Pribadi (HPP)"), h("span", { className: "notranslate", translate: "no" }, fmtRp(allowance.hppPrive))),
                      h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", null, "Tarik Tunai / Bayar Utang"), h("span", { className: "notranslate", translate: "no" }, fmtRp(allowance.tarikTunaiPemilik))),
                      (snap.susutHpp30 || 0) > 0
                        ? h("div", { style: { display: "flex", justifyContent: "space-between", color: "#991B1B" } }, h("span", null, `Barang Rusak / Susut (${snap.susutCount30}x)`), h("span", { className: "notranslate", translate: "no" }, fmtRp(snap.susutHpp30)))
                        : null,
                    ),
                  ),

                  // Radar Belanja
                  h("div", { style: card },
                    h("div", { style: { fontWeight: 800, fontSize: 13, color: "#123D3B", marginBottom: 6 } }, "Saran Belanja Stok"),
                    h("div", { style: { fontSize: 11.5, fontWeight: 700, color: "#166534", marginBottom: 3 } }, `Wajib Beli (${radar.priorityBuy.length})`),
                    radar.priorityBuy.length === 0
                      ? h("div", { style: { fontSize: 11.5, color: "#64748B", marginBottom: 8 } }, "Belum ada barang laris yang mendesak.")
                      : h("div", { style: { display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 } },
                          radar.priorityBuy.map((x) => h("div", { key: x.id, style: { display: "flex", justifyContent: "space-between", fontSize: 11.5, background: "#F0FDF4", padding: "5px 8px", borderRadius: 6 } },
                            h("strong", { style: { color: "#14532D" } }, x.name),
                            h("span", { style: { color: "#166534" } }, x.reason),
                          )),
                        ),
                    h("div", { style: { fontSize: 11.5, fontWeight: 700, color: "#9A3412", marginBottom: 3 } }, `Tahan Dulu (${radar.holdBack.length})`),
                    radar.holdBack.length === 0
                      ? h("div", { style: { fontSize: 11.5, color: "#64748B" } }, "Tidak ada stok lambat laku bernilai besar.")
                      : h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
                          radar.holdBack.map((x) => h("div", { key: x.id, style: { display: "flex", justifyContent: "space-between", fontSize: 11.5, background: "#FFF7ED", padding: "5px 8px", borderRadius: 6 } },
                            h("strong", { style: { color: "#7C2D12" } }, x.name),
                            h("span", { style: { color: "#9A3412" } }, x.reason),
                          )),
                        ),
                  ),

                  // Collapsible Quick Calculator (replaces separate confusing Simulasi tab!)
                  h("div", { style: card },
                    h("button", {
                      type: "button",
                      onClick: () => setSimOpen((v) => !v),
                      style: { width: "100%", border: "none", background: "none", padding: 0, display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer", textAlign: "left" },
                    },
                      h("div", null,
                        h("div", { style: { fontWeight: 800, fontSize: 13, color: "#123D3B" } }, "Tes Ambil Uang / Tawaran Pinjaman"),
                        h("div", { style: { fontSize: 11, color: "#64748B" } }, "Hitung dulu aman enggak sebelum ambil uang atau pinjam."),
                      ),
                      h("span", { style: { fontSize: 12, fontWeight: 800, color: "#1F5E5B", whiteSpace: "nowrap" } }, simOpen ? "Tutup ▲" : "Buka ▼"),
                    ),
                    simOpen
                      ? h("div", { style: { marginTop: 10, paddingTop: 10, borderTop: "1px solid #E5ECE9", display: "flex", flexDirection: "column", gap: 10 } },
                          (() => {
                            const sb = statusBadge(simWRes.status);
                            return h("div", { style: { background: "#F8FAF9", borderRadius: 9, padding: 9, border: "1px solid #E2EAE7" } },
                              h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5 } },
                                h("strong", { style: { fontSize: 12, color: "#123D3B" } }, "Kalau Ambil / Bayar Utang"),
                                h("span", { style: { fontSize: 10, fontWeight: 800, padding: "2px 6px", borderRadius: 5, background: sb.bg, color: sb.color } }, sb.label),
                              ),
                              h("input", { type: "number", inputMode: "numeric", value: simW, onChange: (e) => setSimW(e.target.value), placeholder: "Nominal ambil (Rp)", style: { ...miniInp, marginBottom: 6, fontWeight: 700 } }),
                              h("div", { style: { fontSize: 11.5, display: "flex", flexDirection: "column", gap: 2, marginBottom: 5 } },
                                h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", null, "Sisa Uang Napas"), h("strong", { className: "notranslate", translate: "no", style: { color: simWRes.sisaNapas >= 0 ? "#15803D" : "#B91C1C" } }, fmtRp(simWRes.sisaNapas))),
                                h("div", { style: { display: "flex", justifyContent: "space-between", color: simWRes.dipsIntoCapital > 0 ? "#B91C1C" : "#15803D" } }, h("span", null, "Memakai modal toko"), h("strong", { className: "notranslate", translate: "no" }, fmtRp(simWRes.dipsIntoCapital))),
                              ),
                              h("div", { style: { fontSize: 11, color: sb.color, lineHeight: 1.35 } }, h("strong", null, simWRes.headline + ". "), simWRes.advice),
                            );
                          })(),
                          (() => {
                            const lb = statusBadge(loanRes.verdict);
                            return h("div", { style: { background: "#F8FAF9", borderRadius: 9, padding: 9, border: "1px solid #E2EAE7" } },
                              h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5 } },
                                h("strong", { style: { fontSize: 12, color: "#123D3B" } }, "Kalau Pinjam Modal + Bunga"),
                                h("span", { style: { fontSize: 10, fontWeight: 800, padding: "2px 6px", borderRadius: 5, background: lb.bg, color: lb.color } }, lb.label),
                              ),
                              h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginBottom: 6 } },
                                h("div", null, h("div", { style: { fontSize: 10, color: "#64748B" } }, "Pokok (Rp)"), h("input", { type: "number", inputMode: "numeric", value: loanP, onChange: (e) => setLoanP(e.target.value), style: miniInp })),
                                h("div", null, h("div", { style: { fontSize: 10, color: "#64748B" } }, "Tenor (bln)"), h("input", { type: "number", min: 1, inputMode: "numeric", value: loanT, onChange: (e) => setLoanT(e.target.value), style: miniInp })),
                                h("div", null, h("div", { style: { fontSize: 10, color: "#64748B" } }, "Bunga (%)"), h("input", { type: "text", inputMode: "decimal", value: loanR, onChange: (e) => setLoanR(e.target.value), style: miniInp })),
                                h("div", null, h("div", { style: { fontSize: 10, color: "#64748B" } }, "Jenis"), h("select", { value: loanMode, onChange: (e) => setLoanMode(e.target.value), style: miniInp }, h("option", { value: "flat_monthly" }, "Flat / bln"), h("option", { value: "flat_total" }, "Flat total"))),
                              ),
                              h("div", { style: { fontSize: 11.5, display: "flex", flexDirection: "column", gap: 2, marginBottom: 5 } },
                                h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", null, "Cicilan / bln"), h("strong", { className: "notranslate", translate: "no" }, fmtRp(loanRes.cicilan))),
                                h("div", { style: { display: "flex", justifyContent: "space-between" } }, h("span", null, "Beban vs Laba"), h("strong", null, loanRes.ratio >= 999 ? ">100%" : `${loanRes.ratio}%`)),
                              ),
                              h("div", { style: { fontSize: 11, color: lb.color, lineHeight: 1.35, marginBottom: 6 } }, h("strong", null, loanRes.headline + ". "), loanRes.advice),
                              h("button", {
                                type: "button",
                                onClick: () => {
                                  setMTab("tanya");
                                  askManager(`Saya dapat tawaran pinjaman ${fmtRp(loanRes.p)} tenor ${loanRes.t} bulan, bunga ${loanR}% (${loanMode === "flat_monthly" ? "flat/bulan" : "flat total"}), cicilan sekitar ${fmtRp(loanRes.cicilan)}/bulan. Cocok enggak dengan kondisi toko saya sekarang?`);
                                },
                                style: { width: "100%", padding: "7px 10px", borderRadius: 7, border: "1px solid #1F5E5B", background: "#E8F3F1", color: "#1F5E5B", fontWeight: 700, fontSize: 11.5, cursor: "pointer" },
                              }, "Tanyakan Tawaran Ini ke AI →"),
                            );
                          })(),
                        )
                      : null,
                  ),

                  h("button", {
                    type: "button",
                    onClick: () => setMTab("tanya"),
                    style: { width: "100%", padding: "11px 14px", borderRadius: 10, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer" },
                  }, "Tanya Strategi ke Manajer AI →"),
                )
              : null,
          )
        : null,

      // === TAB 2: TANYA AI (FIXED PINNED COMPOSER + VOICE + PHOTO/FILE + TTS) ===
      mTab === "tanya"
        ? h("div", { style: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" } },
            // Scrollable messages area ONLY (composer sits cleanly OUTSIDE below!)
            h("div", { className: "aw-ai-scroll", style: { flex: 1, minHeight: 0, overflowY: "auto", padding: "10px 10px 12px", display: "flex", flexDirection: "column", gap: 8 } },
              // Quick prompts
              h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5 } },
                [
                  ["Evaluasi bulan ini", "Evaluasi performa toko 30 hari terakhir secara jujur: mana yang bagus, mana yang bocor, dan langkah paling penting minggu ini."],
                  ["Cek uang aman", "Jelaskan kondisi Uang Napas toko saya saat ini dan batas aman bila harus bayar tagihan mendadak."],
                  ["Prioritas belanja", "Dari data stok dan kecepatan laku sekarang, barang apa yang wajib dibeli duluan dan mana yang harus ditahan?"],
                  ["Tes pinjaman", "Saya sedang mempertimbangkan pinjaman modal tambahan. Apa batas cicilan maksimal yang aman untuk toko saya sekarang?"],
                  ["Produk baru", "Kalau saya mau tambah produk baru, berapa margin minimal dan budget uji coba yang aman sesuai uang napas toko sekarang?"],
                ].map(([lbl, prompt]) =>
                  h("button", {
                    key: lbl, type: "button", disabled: qSending,
                    onClick: () => askManager(prompt),
                    style: { padding: "5px 9px", borderRadius: 8, border: "1px solid #CBD9D6", background: "#fff", color: "#123D3B", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap", cursor: "pointer", flexShrink: 0 },
                  }, lbl),
                ),
              ),

              chatMsgs.length === 0
                ? h("div", { style: { ...card, background: "#E8F3F1", borderColor: "#C5DCD7", fontSize: 12.5, color: "#123D3B", lineHeight: 1.5 } },
                    "Halo Bos! Saya sudah baca data asli tokomu (kas, titipan, utang, stok, Ambil Pribadi, dan untung 30 hari). Kamu bisa ketik, tekan mic untuk bicara, atau lampirkan foto/screenshot pinjaman & produk baru.")
                : chatMsgs.map((m) =>
                    h("div", {
                      key: m.id,
                      style: {
                        alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                        maxWidth: "92%",
                        padding: "9px 11px",
                        borderRadius: 11,
                        fontSize: 12.5,
                        lineHeight: 1.5,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        background: m.role === "user" ? "#1F5E5B" : "#fff",
                        color: m.role === "user" ? "#fff" : "#123D3B",
                        border: m.role === "user" ? "none" : "1px solid #DCE5E2",
                      },
                    },
                      m.hasImg ? h("div", { style: { fontSize: 10.5, opacity: 0.85, marginBottom: 3 } }, "[Foto / Screenshot terlampir]") : null,
                      m.fileName ? h("div", { style: { fontSize: 10.5, opacity: 0.85, marginBottom: 3 } }, `[File: ${m.fileName}]`) : null,
                      m.role === "assistant"
                        ? String(m.text || "").split("\n").map((line, li) => {
                            const t = line.trim();
                            if (!t || /^-{3,}$/.test(t)) return t ? h("div", { key: li, style: { borderTop: "1px solid #E2E8F0", margin: "5px 0" } }) : h("div", { key: li, style: { height: 5 } });
                            const isBullet = /^[*•-]\s+/.test(t);
                            const isHead = /^#{1,4}\s+/.test(t);
                            const cleaned = t.replace(/^#{1,4}\s+/, "").replace(/^[*•-]\s+/, "");
                            const parts = cleaned.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((seg, si) =>
                              seg.startsWith("**") && seg.endsWith("**")
                                ? h("strong", { key: si, style: { fontWeight: 700, color: "#0F3D3A" } }, seg.slice(2, -2))
                                : seg.replace(/\*(.*?)\*/g, "$1"),
                            );
                            if (isHead) return h("div", { key: li, style: { fontWeight: 800, fontSize: 12.5, color: "#123D3B", marginTop: 4 } }, ...parts);
                            if (isBullet) return h("div", { key: li, style: { display: "flex", gap: 6, paddingLeft: 2 } }, h("span", { style: { color: "#1F5E5B", fontWeight: 700 } }, "•"), h("span", null, ...parts));
                            return h("div", { key: li }, ...parts);
                          })
                        : m.text,
                      m.role === "assistant"
                        ? h("div", { style: { marginTop: 6, paddingTop: 4, borderTop: "1px solid #EEF2F1", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 } },
                            h("span", { style: { fontSize: 10, color: "#64748B" } }, m.provider || "Manajer AI"),
                            speakReply
                              ? h("button", {
                                  type: "button",
                                  onClick: () => speakReply(String(m.text || "").replace(/[*#`_]/g, "").slice(0, 320)),
                                  style: { border: "1px solid #CBD9D6", background: "#F5F7F6", color: "#1F5E5B", borderRadius: 6, padding: "2px 7px", fontSize: 10.5, fontWeight: 700, cursor: "pointer" },
                                }, "Dengar")
                              : null,
                          )
                        : null,
                    ),
                  ),

              qSending ? h("div", { style: { fontSize: 12, color: "#4B6361", fontStyle: "italic", padding: "2px 4px" } }, "Manajer AI sedang menganalisa angka tokomu...") : null,
              chatMsgs.length > 0 && !qSending
                ? h("button", {
                    type: "button",
                    onClick: () => persistChat([]),
                    style: { alignSelf: "flex-end", border: "none", background: "none", color: "#64748B", fontSize: 11, cursor: "pointer", padding: "2px 4px" },
                  }, "Bersihkan diskusi")
                : null,
              h("div", { ref: msgEndRef, style: { height: 2 } }),
            ),

            // PINNED BOTTOM COMPOSER (flexShrink: 0 — NEVER overlaps or scrolls over AI replies!)
            h("div", { style: { flexShrink: 0, background: "#F8FAF9", borderTop: "1px solid #DCE5E2", padding: "7px 8px 8px", display: "flex", flexDirection: "column", gap: 6, position: "relative" } },
              // Live listening/recording banner
              qRecState !== "idle"
                ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, background: "#FEF2F2", border: "1px solid #FECACA", padding: "6px 9px", borderRadius: 8, fontSize: 11.5, color: "#991B1B" } },
                    h("span", { style: { fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, qRecText || "Mendengarkan..."),
                    h("div", { style: { display: "flex", gap: 5, flexShrink: 0 } },
                      h("button", { type: "button", onClick: () => stopManagerVoice(false), style: { border: "none", background: "#1F5E5B", color: "#fff", borderRadius: 6, padding: "3px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "Kirim"),
                      h("button", { type: "button", onClick: () => stopManagerVoice(true), style: { border: "1px solid #FCA5A5", background: "#fff", color: "#991B1B", borderRadius: 6, padding: "3px 7px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "Batal"),
                    ),
                  )
                : null,

              // Attachment preview chips
              qImg || qFile
                ? h("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 } },
                    qImg ? h("div", { style: { display: "flex", alignItems: "center", gap: 6, background: "#FEF3C7", padding: "4px 8px", borderRadius: 7, fontSize: 11, color: "#92400E", fontWeight: 600 } },
                      "Foto siap dikirim",
                      h("button", { type: "button", onClick: () => setQImg(null), style: { border: "none", background: "none", color: "#991B1B", fontWeight: 800, cursor: "pointer", padding: 0 } }, "×"),
                    ) : null,
                    qFile ? h("div", { style: { display: "flex", alignItems: "center", gap: 6, background: "#E0F2FE", padding: "4px 8px", borderRadius: 7, fontSize: 11, color: "#075985", fontWeight: 600 } },
                      qFile.name,
                      h("button", { type: "button", onClick: () => setQFile(null), style: { border: "none", background: "none", color: "#991B1B", fontWeight: 800, cursor: "pointer", padding: 0 } }, "×"),
                    ) : null,
                  )
                : null,

              // Attachment menu popover (Foto / Screenshot vs File / Audio)
              attachOpen
                ? h("div", { style: { display: "flex", gap: 6, background: "#fff", border: "1px solid #CBD9D6", borderRadius: 9, padding: 6 } },
                    h("button", { type: "button", onClick: () => { setAttachOpen(false); imgRef.current && imgRef.current.click(); }, style: { flex: 1, padding: "7px 8px", borderRadius: 7, border: "1px solid #CBD9D6", background: "#F8FAF9", color: "#123D3B", fontSize: 11.5, fontWeight: 700, cursor: "pointer" } }, "Foto / Screenshot"),
                    h("button", { type: "button", onClick: () => { setAttachOpen(false); fileRef.current && fileRef.current.click(); }, style: { flex: 1, padding: "7px 8px", borderRadius: 7, border: "1px solid #CBD9D6", background: "#F8FAF9", color: "#123D3B", fontSize: 11.5, fontWeight: 700, cursor: "pointer" } }, "File / Audio"),
                  )
                : null,

              h("input", {
                ref: imgRef, type: "file", accept: "image/*", style: { display: "none" },
                onChange: async (e) => {
                  const f = e.target.files && e.target.files[0];
                  if (!f) return;
                  try { setQImg(await compressImageToBase64(f)); } catch (err2) { setErr("Gagal membaca foto."); }
                  e.target.value = "";
                },
              }),
              h("input", {
                ref: fileRef, type: "file", accept: "audio/*,.txt,.csv,.json", style: { display: "none" },
                onChange: (e) => {
                  const f = e.target.files && e.target.files[0];
                  if (!f) return;
                  if (f.type && f.type.startsWith("audio/")) {
                    const r = new FileReader();
                    r.onloadend = () => {
                      const b64 = String(r.result || "").replace(/^data:[^;]+;base64,/, "");
                      if (b64) setQFile({ name: f.name, kind: "audio", base64: b64, mimeType: f.type.split(";")[0] });
                    };
                    r.readAsDataURL(f);
                  } else {
                    const r = new FileReader();
                    r.onloadend = () => setQFile({ name: f.name, kind: "text", content: String(r.result || "").slice(0, 4000) });
                    r.readAsText(f);
                  }
                  e.target.value = "";
                },
              }),

              // Input Row (identical clean feel to Obrolan!)
              h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
                h("button", {
                  type: "button",
                  "aria-label": "Lampirkan foto atau file",
                  onClick: () => setAttachOpen((v) => !v),
                  style: { width: 38, height: 38, borderRadius: 10, border: "1px solid #CBD9D6", background: attachOpen ? "#E8F3F1" : "#fff", color: "#1F5E5B", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, fontSize: 18, fontWeight: 700 },
                }, "+"),
                h("input", {
                  type: "text",
                  value: qText,
                  onChange: (e) => setQText(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === "Enter" && !e.shiftKey && (qText.trim() || qImg || qFile)) {
                      e.preventDefault();
                      askManager();
                    }
                  },
                  placeholder: "Tanya strategi, utang, atau kirim foto...",
                  style: { flex: 1, minWidth: 0, height: 38, padding: "0 10px", borderRadius: 10, border: "1px solid #CBD9D6", fontSize: 13, background: "#fff", outline: "none" },
                }),
                hasSpeechRecognition() && onToggleVoiceMode
                  ? h("button", {
                      type: "button",
                      onClick: onToggleVoiceMode,
                      title: voiceMode === "fast" ? "Suara Cepat (live teks)" : "Suara HD (rekam audio)",
                      style: { height: 38, padding: "0 7px", borderRadius: 10, border: "1px solid #CBD9D6", background: voiceMode === "fast" ? "#E8F3F1" : "#FFFBEB", color: voiceMode === "fast" ? "#1F5E5B" : "#92400E", fontSize: 10.5, fontWeight: 800, cursor: "pointer", flexShrink: 0 },
                    }, voiceMode === "fast" ? "Cepat" : "HD")
                  : null,
                (qText.trim() || qImg || qFile)
                  ? h("button", {
                      type: "button",
                      disabled: qSending,
                      onClick: () => askManager(),
                      style: { height: 38, padding: "0 12px", borderRadius: 10, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 800, fontSize: 12.5, cursor: "pointer", flexShrink: 0, opacity: qSending ? 0.6 : 1 },
                    }, "Kirim")
                  : h("button", {
                      type: "button",
                      "data-testid": "mgr-mic-btn",
                      onClick: startManagerVoice,
                      "aria-label": "Bicara ke Manajer AI",
                      style: { height: 38, minWidth: 42, borderRadius: 10, border: "none", background: qRecState !== "idle" ? "#DC2626" : "#1F5E5B", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0 },
                    },
                    h("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" },
                      h("path", { d: "M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" }),
                      h("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }),
                      h("line", { x1: 12, y1: 19, x2: 12, y2: 23 }),
                      h("line", { x1: 8, y1: 23, x2: 16, y2: 23 }),
                    ),
                  ),
              ),
            ),
          )
        : null,

      // === TAB 3: UTANG ===
      mTab === "utang"
        ? h("div", { className: "aw-ai-scroll", style: { flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 10 } },
            debtMsg ? h("div", { style: { padding: "7px 10px", borderRadius: 8, background: "#DCFCE7", color: "#166534", fontSize: 11.5, fontWeight: 600 } }, debtMsg) : null,
            snap
              ? h(React.Fragment, null,
                  h("div", { style: card },
                    h("div", { style: { fontWeight: 800, fontSize: 13, color: "#123D3B", marginBottom: 6 } }, "Kewajiban Otomatis dari Toko"),
                    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "3px 0" } },
                      h("span", { style: { color: "#4B6361" } }, "Titipan / Konsinyasi"),
                      h("strong", { className: "notranslate", translate: "no" }, fmtRp(breath.consignmentDebt)),
                    ),
                    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "3px 0" } },
                      h("span", { style: { color: "#4B6361" } }, "Utang Supplier Aktif"),
                      h("strong", { className: "notranslate", translate: "no" }, fmtRp(breath.supplierDebt)),
                    ),
                  ),
                  h("div", { style: card },
                    h("div", { style: { fontWeight: 800, fontSize: 13, color: "#123D3B", marginBottom: 6 } }, "Utang / Pinjaman Luar (Fleksibel)"),
                    h("div", { style: { fontSize: 11, color: "#64748B", marginBottom: 8 } },
                      "Catat utang pribadi atau pinjaman modal yang kadang dibayar dari toko — sisa utangnya ikut ter-backup."),
                    (snap.externalDebts || []).length === 0
                      ? h("div", { style: { fontSize: 12, color: "#64748B", marginBottom: 8 } }, "Belum ada catatan utang luar.")
                      : h("div", { style: { display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 } },
                          (snap.externalDebts || []).map((d) =>
                            h("div", { key: d.id, style: { border: "1px solid #DCE5E2", borderRadius: 9, padding: "8px 9px", background: "#F8FAF9" } },
                              h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 } },
                                h("div", null,
                                  h("div", { style: { fontWeight: 700, fontSize: 12.5, color: "#123D3B" } }, d.name, d.nearTerm ? h("span", { style: { marginLeft: 5, fontSize: 10, color: "#9A3412", fontWeight: 800 } }, "• Dekat") : null),
                                  d.note || d.cicilan ? h("div", { style: { fontSize: 11, color: "#64748B" } }, [d.cicilan ? `Cicilan ${fmtRp(d.cicilan)}/bln` : "", d.note].filter(Boolean).join(" · ")) : null,
                                ),
                                h("strong", { className: "notranslate", translate: "no", style: { fontSize: 13, color: d.remaining > 0 ? "#B91C1C" : "#15803D" } }, d.remaining > 0 ? fmtRp(d.remaining) : "LUNAS"),
                              ),
                              h("div", { style: { display: "flex", gap: 6, marginTop: 6 } },
                                d.remaining > 0
                                  ? h("button", { type: "button", onClick: () => { setPayTargetId(payTargetId === d.id ? null : d.id); setPayAmt(String(d.cicilan || "")); }, style: { padding: "5px 10px", borderRadius: 6, border: "none", background: "#1F5E5B", color: "#fff", fontSize: 11.5, fontWeight: 700, cursor: "pointer" } }, "Bayar Cicilan")
                                  : null,
                                h("button", { type: "button", onClick: () => removeExternalDebt(d.id), style: { padding: "5px 9px", borderRadius: 6, border: "1px solid #FECACA", background: "#fff", color: "#991B1B", fontSize: 11, cursor: "pointer" } }, "Hapus"),
                              ),
                              payTargetId === d.id
                                ? h("div", { style: { marginTop: 8, paddingTop: 8, borderTop: "1px dashed #CBD9D6", display: "flex", flexDirection: "column", gap: 6 } },
                                    h("input", { type: "number", inputMode: "numeric", value: payAmt, onChange: (e) => setPayAmt(e.target.value), placeholder: "Nominal bayar (Rp)", style: miniInp }),
                                    h("label", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 } },
                                      h("input", { type: "checkbox", checked: payDeduct, onChange: (e) => setPayDeduct(e.target.checked) }),
                                      "Ambil dari kas toko (dicatat Tarik Pemilik / Bayar Utang)",
                                    ),
                                    payDeduct
                                      ? h("select", { value: payPocket, onChange: (e) => setPayPocket(e.target.value), style: miniInp },
                                          h("option", { value: "laci" }, "Dari Laci Tunai"),
                                          h("option", { value: "saldo" }, "Dari Saldo / Rekening"),
                                        )
                                      : null,
                                    h("button", { type: "button", onClick: () => payExternalDebt(d), style: { padding: "7px 10px", borderRadius: 7, border: "none", background: "#15803D", color: "#fff", fontWeight: 700, fontSize: 12, cursor: "pointer" } }, "Simpan Pembayaran"),
                                  )
                                : null,
                            ),
                          ),
                        ),
                    h("div", { style: { borderTop: "1px solid #E5ECE9", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 } },
                      h("div", { style: { fontWeight: 700, fontSize: 12, color: "#123D3B" } }, "+ Tambah Utang / Pinjaman"),
                      h("input", { value: dName, onChange: (e) => setDName(e.target.value), placeholder: "Nama (mis. Pinjaman Keluarga / KUR)", style: miniInp }),
                      h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 } },
                        h("input", { type: "number", inputMode: "numeric", value: dRem, onChange: (e) => setDRem(e.target.value), placeholder: "Sisa utang (Rp)", style: miniInp }),
                        h("input", { type: "number", inputMode: "numeric", value: dCicilan, onChange: (e) => setDCicilan(e.target.value), placeholder: "Cicilan/bln (opsional)", style: miniInp }),
                      ),
                      h("input", { value: dNote, onChange: (e) => setDNote(e.target.value), placeholder: "Catatan bunga / jatuh tempo", style: miniInp }),
                      h("label", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#334155" } },
                        h("input", { type: "checkbox", checked: dNear, onChange: (e) => setDNear(e.target.checked) }),
                        "Jatuh tempo dekat (kunci dari Uang Napas)",
                      ),
                      h("button", { type: "button", onClick: addExternalDebt, style: { padding: "8px 12px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 12.5, cursor: "pointer" } }, "Simpan Utang"),
                    ),
                  ),
                )
              : h("div", { style: { padding: 20, textAlign: "center", fontSize: 12, color: "#64748B" } }, "Memuat data utang..."),
          )
        : null,
    );
  }

  // Standalone Router AI Card (lives cleanly in Pengaturan & Data -> Bot & AI)
  function AWRouterSettingsCard() {
    const h = React.createElement;
    const { useState, useEffect } = React;
    const [providers, setProviders] = useState(() => {
      const saved = loadStoredJson(ROUTER_STORAGE_KEY, null);
      return Array.isArray(saved) && saved.length > 0 ? saved : DEFAULT_PROVIDERS;
    });
    const [strategy, setStrategy] = useState(() => loadStoredJson(ROUTER_STRATEGY_KEY, "sequential") === "round_robin" ? "round_robin" : "sequential");
    const [newName, setNewName] = useState("Gemini API");
    const [newUrl, setNewUrl] = useState(ROUTER_PRESETS[0].baseUrl);
    const [newModel, setNewModel] = useState(ROUTER_PRESETS[0].model);
    const [newKey, setNewKey] = useState("");
    const [testMap, setTestMap] = useState({});
    const [msg, setMsg] = useState("");

    useEffect(() => {
      const onSync = () => {
        const saved = loadStoredJson(ROUTER_STORAGE_KEY, null);
        if (Array.isArray(saved) && saved.length > 0) setProviders(saved);
        const st = loadStoredJson(ROUTER_STRATEGY_KEY, "sequential");
        setStrategy(st === "round_robin" ? "round_robin" : "sequential");
      };
      window.addEventListener("aw-router-updated", onSync);
      return () => window.removeEventListener("aw-router-updated", onSync);
    }, []);

    const saveList = (next) => {
      setProviders(next);
      saveStoredJson(ROUTER_STORAGE_KEY, next);
      window.dispatchEvent(new CustomEvent("aw-router-updated"));
    };
    const saveStrategy = (nextSt) => {
      setStrategy(nextSt);
      saveStoredJson(ROUTER_STRATEGY_KEY, nextSt);
      window.dispatchEvent(new CustomEvent("aw-router-updated"));
    };

    const runTest = async (p) => {
      setTestMap((prev) => ({ ...prev, [p.id]: { ok: null, msg: "Mengetes kecepatan..." } }));
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 9000);
      const t0 = Date.now();
      try {
        if (p.type === "server") {
          const resp = await fetch("/api/assistant/command", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: "Balas singkat: ok", context: { storeName: "AW Store", mode: "karyawan", products: [], wallets: [] } }),
            signal: ctrl.signal,
          });
          clearTimeout(tm);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const d = await resp.json().catch(() => ({}));
          setTestMap((prev) => ({ ...prev, [p.id]: { ok: true, msg: `Aktif & cepat (${d.latencyMs || (Date.now() - t0)} ms)` } }));
        } else {
          const r = await callOpenAiCompatibleProvider(p, {
            text: "Balas singkat: ok",
            sysPrompt: "Balas singkat saja.",
            signal: ctrl.signal,
            temperature: 0,
          });
          clearTimeout(tm);
          setTestMap((prev) => ({ ...prev, [p.id]: { ok: true, msg: `Aktif & cepat (${r.latencyMs} ms)` } }));
        }
      } catch (e) {
        clearTimeout(tm);
        setTestMap((prev) => ({ ...prev, [p.id]: { ok: false, msg: e && e.name === "AbortError" ? "Lambat / timeout (>9 dtk)" : (e && e.message) || "Gagal terhubung" } }));
      }
    };

    const inpStyle = { width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 8, border: "1px solid #D5DDD9", fontSize: 12.5, background: "#fff" };

    return h("div", { style: { background: "#fff", borderRadius: 12, padding: 14, border: "1px solid #E3E7DF" } },
      h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 } },
        h("div", { style: { fontWeight: 700, fontSize: 14, color: "#123D3B" } }, "Router AI & Auto-Failover"),
        h("span", { style: { fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#E8F3F1", color: "#1F5E5B" } }, `${providers.filter((x) => x.enabled).length} aktif`),
      ),
      h("div", { style: { fontSize: 12, color: "#5C6B6A", lineHeight: 1.45, marginBottom: 10 } },
        "Masukkan beberapa API key/model (Gemini, OpenRouter gratis, Groq, atau 9Router). Jika satu kena limit atau lambat, otomatis lompat ke berikutnya dan berputar lagi saat kuota pulih.",
      ),

      // Rotation mode switch
      h("div", { style: { display: "flex", gap: 6, marginBottom: 10 } },
        [
          ["sequential", "Berurutan (Utama → Cadangan)"],
          ["round_robin", "Bergiliran (Bagi Rata Kuota)"],
        ].map(([id, lbl]) =>
          h("button", {
            key: id, type: "button",
            onClick: () => saveStrategy(id),
            style: {
              flex: 1, padding: "7px 8px", borderRadius: 8, fontSize: 11.5, fontWeight: 700, cursor: "pointer",
              border: `1px solid ${strategy === id ? "#1F5E5B" : "#CBD9D6"}`,
              background: strategy === id ? "#1F5E5B" : "#F8FAF9",
              color: strategy === id ? "#fff" : "#334155",
            },
          }, lbl),
        ),
      ),

      // Active provider list
      h("div", { style: { display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 } },
        providers.map((p, idx) => {
          const t = testMap[p.id];
          return h("div", { key: p.id, style: { border: "1px solid #DCE5E2", borderRadius: 10, padding: "9px 10px", background: p.enabled ? "#F8FAF9" : "#F3F4F6", opacity: p.enabled ? 1 : 0.7 } },
            h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 } },
              h("div", { style: { minWidth: 0, flex: 1 } },
                h("div", { style: { fontSize: 12.5, fontWeight: 800, color: "#123D3B", display: "flex", alignItems: "center", gap: 5 } },
                  h("span", { style: { fontSize: 10, background: "#E8F3F1", color: "#1F5E5B", padding: "1px 5px", borderRadius: 5 } }, `#${idx + 1}`),
                  h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, p.name),
                ),
                h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                  p.type === "server" ? "Bawaan Server · Gemini Flash Lite" : `${p.model || "auto"} · ${p.apiKey ? "Key tersimpan" : "Tanpa key"}`,
                ),
              ),
            ),
            h("div", { style: { display: "flex", gap: 5, marginTop: 7, flexWrap: "wrap" } },
              h("button", { type: "button", onClick: () => saveList(providers.map((x) => x.id === p.id ? { ...x, enabled: !x.enabled } : x)), style: { border: "1px solid #CBD9D6", background: p.enabled ? "#DCFCE7" : "#fff", color: p.enabled ? "#166534" : "#4B5563", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, p.enabled ? "Aktif" : "Mati"),
              h("button", { type: "button", onClick: () => runTest(p), style: { border: "1px solid #1F5E5B", background: "#fff", color: "#1F5E5B", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "Tes"),
              idx > 0 ? h("button", { type: "button", onClick: () => { const n = providers.slice(); const tmp = n[idx - 1]; n[idx - 1] = n[idx]; n[idx] = tmp; saveList(n); }, style: { border: "1px solid #CBD9D6", background: "#fff", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "↑") : null,
              idx < providers.length - 1 ? h("button", { type: "button", onClick: () => { const n = providers.slice(); const tmp = n[idx + 1]; n[idx + 1] = n[idx]; n[idx] = tmp; saveList(n); }, style: { border: "1px solid #CBD9D6", background: "#fff", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "↓") : null,
              p.type !== "server" ? h("button", { type: "button", onClick: () => saveList(providers.filter((x) => x.id !== p.id)), style: { marginLeft: "auto", border: "none", background: "#FEE2E2", color: "#991B1B", borderRadius: 6, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" } }, "Hapus") : null,
            ),
            t ? h("div", { style: { marginTop: 5, fontSize: 11, fontWeight: 700, color: t.ok === true ? "#166534" : t.ok === false ? "#991B1B" : "#4B6361" } }, t.msg) : null,
          );
        }),
      ),

      // Add new provider form
      h("div", { style: { borderTop: "1px solid #E5ECE9", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { fontWeight: 700, fontSize: 12.5, color: "#123D3B" } }, "+ Tambah API Key / Model Cadangan"),
        h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5 } },
          ROUTER_PRESETS.map((pr) =>
            h("button", {
              key: pr.label, type: "button",
              onClick: () => { setNewName(pr.name); setNewUrl(pr.baseUrl); setNewModel(pr.model); },
              style: { padding: "4px 9px", borderRadius: 7, border: "1px solid #CBD9D6", background: newName === pr.name ? "#1F5E5B" : "#F5F6F1", color: newName === pr.name ? "#fff" : "#1F5E5B", fontSize: 11, fontWeight: 700, cursor: "pointer" },
            }, pr.label),
          ),
        ),
        h("input", { value: newName, onChange: (e) => setNewName(e.target.value), placeholder: "Nama (mis. Gemini Cadangan 2 / OpenRouter)", style: inpStyle }),
        h("input", { value: newUrl, onChange: (e) => setNewUrl(e.target.value), placeholder: "Endpoint URL (.../chat/completions)", style: inpStyle }),
        h("input", { value: newModel, onChange: (e) => setNewModel(e.target.value), placeholder: "Model (mis. gemini-3.5-flash-lite, openrouter/free)", style: inpStyle }),
        h("input", { type: "password", value: newKey, onChange: (e) => setNewKey(e.target.value), placeholder: "API Key (opsional untuk 9Router lokal)", style: inpStyle }),
        h("button", {
          type: "button",
          onClick: () => {
            if (!newName.trim() || !newUrl.trim()) { setMsg("Isi nama dan URL endpoint dulu."); return; }
            saveList(providers.concat([{ id: `prov_${Date.now()}`, name: newName.trim(), type: "openai", baseUrl: newUrl.trim(), model: newModel.trim() || "auto", apiKey: newKey.trim(), enabled: true }]));
            setNewKey("");
            setMsg("Berhasil ditambahkan ke antrean failover!");
            setTimeout(() => setMsg(""), 3000);
          },
          style: { width: "100%", padding: "9px 12px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 12.5, cursor: "pointer" },
        }, "Tambahkan ke Antrean"),
        msg ? h("div", { style: { fontSize: 11.5, color: "#166534", fontWeight: 700 } }, msg) : null,
        h("div", { style: { fontSize: 10.5, color: "#64748B", lineHeight: 1.4 } },
          "API Key disimpan khusus di browser perangkat ini (aman untuk tablet pribadi toko). Untuk server pusat, bisa juga dipasang di Secrets (GEMINI_API_KEYS, OPENROUTER_API_KEY, GROQ_API_KEY).",
        ),
      ),
    );
  }


  // Telegram Connection Card for Pengaturan (CadanganTab)
  function AWTelegramSettingsCard(props) {
    const h = React.createElement;
    const { useState, useEffect } = React;
    const [status, setStatus] = useState({ connected: false, botUsername: "", ownerChatIdMasked: "", hasToken: false, lastError: "" });
    const [botToken, setBotToken] = useState("");
    const [ownerChatId, setOwnerChatId] = useState("");
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const [err, setErr] = useState("");

    const refresh = () => {
      fetch("/api/telegram/status")
        .then((r) => r.json())
        .then((d) => setStatus(d))
        .catch(() => {});
    };
    useEffect(refresh, []);

    const handleConnect = async () => {
      setBusy(true); setMsg(""); setErr("");
      try {
        const r = await fetch("/api/telegram/config", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "AWStore" },
          body: JSON.stringify({ botToken, ownerChatId }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "Gagal menghubungkan Telegram.");
        setBotToken("");
        setMsg(`Berhasil terhubung ke @${d.botUsername || "bot"}! Cek pesan tes di Telegram kamu.`);
        refresh();
      } catch (e) {
        setErr(e.message);
      } finally {
        setBusy(false);
      }
    };

    const handleDisconnect = async () => {
      setBusy(true); setMsg(""); setErr("");
      try {
        await fetch("/api/telegram/config", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "AWStore" },
          body: JSON.stringify({ action: "disconnect" }),
        });
        setMsg("Koneksi Telegram diputuskan.");
        refresh();
      } catch (e) {
        setErr("Gagal memutuskan Telegram.");
      } finally {
        setBusy(false);
      }
    };

    const handleSendRecap = async () => {
      setBusy(true); setMsg(""); setErr("");
      try {
        const text = props.buildDailyRecapText ? props.buildDailyRecapText() : "Rekap belum tersedia.";
        const r = await fetch("/api/telegram/send-recap", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "AWStore" },
          body: JSON.stringify({ text }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "Gagal mengirim rekap.");
        setMsg("Rekap hari ini berhasil dikirim ke Telegram Bos!");
      } catch (e) {
        setErr(e.message);
      } finally {
        setBusy(false);
      }
    };

    return h("div", { style: { background: "#fff", borderRadius: 12, padding: 14, border: "1px solid #E3E7DF", marginBottom: 12 } },
      h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 } },
        h("div", { style: { fontWeight: 700, fontSize: 14 } }, "Asisten AI & Koneksi Telegram"),
        h("span", {
          style: {
            fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999,
            background: status.connected ? "#DCFCE7" : "#F3F4F6",
            color: status.connected ? "#166534" : "#4B5563",
          },
        }, status.connected ? `Terhubung @${status.botUsername}` : "Belum terhubung"),
      ),
      h("div", { style: { fontSize: 12, color: "#5C6B6A", lineHeight: 1.45, marginBottom: 10 } },
        "Asisten AI di dalam kasir sudah aktif otomatis (ikon robot melayang). Hubungkan Bot Telegram di bawah agar kamu bisa kirim suara, teks, atau foto nota dari luar toko — hanya merespons ID Telegram Bos yang didaftarkan.",
      ),
      h("div", { style: { display: "flex", flexDirection: "column", gap: 8, marginBottom: 10 } },
        h("input", {
          type: "password",
          value: botToken,
          onChange: (e) => setBotToken(e.target.value),
          placeholder: status.hasToken ? "Token tersimpan aman (isi jika ingin ganti)" : "Tempel Bot Token dari @BotFather",
          style: { width: "100%", boxSizing: "border-box", padding: "9px 10px", borderRadius: 8, border: "1px solid #D5DDD9", fontSize: 13 },
        }),
        h("input", {
          type: "text",
          inputMode: "numeric",
          value: ownerChatId,
          onChange: (e) => setOwnerChatId(e.target.value.replace(/[^0-9-]/g, "")),
          placeholder: status.ownerChatIdMasked ? `ID Telegram Bos (${status.ownerChatIdMasked})` : "ID Telegram Bos (angka dari @userinfobot)",
          style: { width: "100%", boxSizing: "border-box", padding: "9px 10px", borderRadius: 8, border: "1px solid #D5DDD9", fontSize: 13 },
        }),
      ),
      h("div", { style: { display: "flex", gap: 8, flexWrap: "wrap" } },
        h("button", {
          type: "button",
          disabled: busy,
          onClick: handleConnect,
          style: { padding: "9px 14px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer" },
        }, busy ? "Memproses..." : "Hubungkan & Tes"),
        status.connected
          ? h("button", {
              type: "button",
              disabled: busy,
              onClick: handleSendRecap,
              style: { padding: "9px 14px", borderRadius: 8, border: "1px solid #1F5E5B", background: "#E8F3F1", color: "#1F5E5B", fontSize: 13, fontWeight: 700, cursor: "pointer" },
            }, "Kirim Rekap Sekarang")
          : null,
        status.connected
          ? h("button", {
              type: "button",
              disabled: busy,
              onClick: handleDisconnect,
              style: { padding: "9px 14px", borderRadius: 8, border: "1px solid #FECACA", background: "#FEF2F2", color: "#991B1B", fontSize: 13, fontWeight: 700, cursor: "pointer" },
            }, "Putuskan")
          : null,
      ),
      msg ? h("div", { style: { marginTop: 8, fontSize: 12, color: "#166534", fontWeight: 600 } }, msg) : null,
      err ? h("div", { style: { marginTop: 8, fontSize: 12, color: "#991B1B", fontWeight: 600 } }, err) : null,
      status.lastError && !err ? h("div", { style: { marginTop: 8, fontSize: 11.5, color: "#B45309" } }, `Catatan koneksi: ${status.lastError}`) : null,
      h("div", { style: { marginTop: 10, padding: "8px 10px", borderRadius: 8, background: "#F5F6F1", fontSize: 11.5, color: "#5C6B6A", lineHeight: 1.5 } },
        "Cara dapat token: 1) Buka @BotFather di Telegram, kirim /newbot, salin Bot Token. 2) Buka @userinfobot, salin angka ID kamu. 3) Tekan \"Start\" di bot barumu, lalu klik Hubungkan & Tes di atas.",
      ),
    );
  }

  window.AWAssistantWidget = AWAssistantWidget;
  window.AWTelegramSettingsCard = AWTelegramSettingsCard;
  window.AWRouterSettingsCard = AWRouterSettingsCard;
})();
