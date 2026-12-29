/* Asisten AI Kasir AW Store — Suara, Foto Nota, Multi-Aksi, Kamus Alias, Audit/Undo, & Telegram Bridge */
(function () {
  "use strict";

  const AI_STYLE_ID = "aw-assistant-styles";
  const ORB_POS_KEY = "awstore:ai-orb-pos";
  const MUTE_KEY = "awstore:ai-tts-muted";
  const ALIAS_STORAGE_KEY = "ai-assistant-aliases";
  const LOG_STORAGE_KEY = "ai-assistant-log";
  const ROUTER_STORAGE_KEY = "awstore:ai-router-providers";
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
    { label: "OpenRouter", type: "openai", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1/chat/completions", model: "openrouter/free" },
    { label: "Groq", type: "openai", name: "Groq", baseUrl: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.3-70b-versatile" },
    { label: "9Router", type: "openai", name: "9Router", baseUrl: "http://localhost:20128/v1/chat/completions", model: "auto" },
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

  function orderProviders(providers, cooldownMap) {
    const now = Date.now();
    const enabled = (Array.isArray(providers) ? providers : []).filter((p) => p && p.enabled);
    const ready = enabled.filter((p) => !(cooldownMap[p.id] > now));
    const cooling = enabled
      .filter((p) => cooldownMap[p.id] > now)
      .sort((a, b) => (cooldownMap[a.id] || 0) - (cooldownMap[b.id] || 0));
    return ready.concat(cooling);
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
{"transcript":"...","replyText":"maks 2 kalimat","clarifyQuestion":"","needsOwnerPin":false,"actions":[{"type":"add_to_cart|record_pribadi|add_wallet_tx|adjust_wallet|purchase_stock|create_product|update_product_price|add_note|check_info|delete_tx|learn_alias","summary":"...","items":[{"productId":"","spokenName":"","productName":"","shopName":"","qty":1,"isiPcs":1,"lineSubtotal":0,"unitCost":0}],"penerima":"","kind":"keluar","pocket":"tunai","walletId":"","walletName":"","amount":0,"category":"","note":"","infoTopic":"price|hpp|stock|sales_today|profit|wallets|low_stock|pribadi_today|daily_recap|purchases|expenses|transactions|piutang|utang|notes","dateRange":"today|yesterday|week|month","supplierQuery":"","productQuery":"","targetCash":0,"targetDigital":0}]}
ATURAN: cocokkan salah ucap suara ke PRODUK/ALIAS terdekat. 1 kalimat boleh multi-action. "25rb"=25000, "1,5jt"=1500000. NOTA SHOPEE: gabung semua barang ke 1 purchase_stock (jangan spam create_product kosong!); isi shopName per barang bila terlihat, totalCost=total bayar, isiPcs=isi pack ("20pcs"->20), lineSubtotal=subtotal baris sebelum ongkir. Jika user revisi draft di [Draft: ...], JANGAN minta kirim ulang foto! Untuk pertanyaan belanja/pembelian barang pakai infoTopic:"purchases" (bukan daily_recap!), pengeluaran:"expenses", daftar laku:"transactions", kasbon pelanggan:"piutang", utang toko/konsinyasi:"utang", catatan:"notes", modal/HPP:"hpp". Jika MODE=KARYAWAN dan diminta hapus/saldo/stok/hpp/profit/purchases/expenses/utang -> needsOwnerPin:true.`;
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
      const qtyOrder = Math.max(1, Math.round(Number(it.qty) || 1));
      const isiRaw = Math.round(Number(it.isiPcs) || 0);
      const isiPcs = isiRaw >= 1 ? isiRaw : guessIsiPcsFromName(label);
      const totalPcs = Math.max(1, Math.round(Number(it.totalPcs) || qtyOrder * isiPcs));
      const unitCostRaw = Math.max(0, Math.round(Number(it.unitCost) || 0));
      const lineSubRaw = Math.max(0, Math.round(Number(it.lineSubtotal) || 0));
      const lineSubtotal = lineSubRaw > 0 ? lineSubRaw : unitCostRaw * qtyOrder;
      return {
        ...it,
        rowId: it.rowId || `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
        productName: label,
        spokenName: label,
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
      t === "update_product_price"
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
    const [dupScan, setDupScan] = useState(null);
    const [dupScanning, setDupScanning] = useState(false);
    const [dupCleaning, setDupCleaning] = useState(false);
    const [dupMsg, setDupMsg] = useState("");

    // 9Router-style Multi-Provider Failover State (stored strictly locally on this device)
    const [providers, setProviders] = useState(() => {
      const saved = loadStoredJson(ROUTER_STORAGE_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) return saved;
      return DEFAULT_PROVIDERS;
    });
    const [cooldowns, setCooldowns] = useState({});
    const [newProvName, setNewProvName] = useState("OpenRouter");
    const [newProvUrl, setNewProvUrl] = useState("https://openrouter.ai/api/v1/chat/completions");
    const [newProvKey, setNewProvKey] = useState("");
    const [newProvModel, setNewProvModel] = useState("openrouter/free");
    const [provTestResult, setProvTestResult] = useState({}); // id -> { ok, msg }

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
      try { window.localStorage.setItem(ROUTER_STORAGE_KEY, JSON.stringify(next)); } catch (e) {}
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
        const missing = [];
        (action.items || []).forEach((it) => {
          const p = matchProduct(it.productName || it.spokenName, it.productId, products, aliases);
          if (p) resolved.push({ product: p, qty: Math.max(1, Math.round(Number(it.qty) || 1)) });
          else missing.push(it.spokenName || "barang");
        });
        if (!resolved.length) {
          return { ok: false, message: `Barang tidak ditemukan di daftar: ${missing.join(", ")}.` };
        }
        const undoData = await api.executeAssistantAction({ type: "add_to_cart", items: resolved });
        const summary = resolved.map((x) => `${x.product.name} x${x.qty}`).join(", ");
        await appendLog({ ...baseLog, summary: `Keranjang: ${summary}`, undoData });
        showUndoBanner(`Masuk keranjang: ${summary}`, logId);
        const extra = missing.length ? ` (Belum ketemu: ${missing.join(", ")})` : "";
        return { ok: true, logId, message: `Masuk keranjang: ${summary}.${extra}` };
      }

      if (action.type === "record_pribadi") {
        const resolved = [];
        const missing = [];
        (action.items || []).forEach((it) => {
          const p = matchProduct(it.productName || it.spokenName, it.productId, products, aliases);
          if (p) resolved.push({ product: p, qty: Math.max(1, Math.round(Number(it.qty) || 1)) });
          else missing.push(it.spokenName || "barang");
        });
        if (!resolved.length) {
          return { ok: false, message: `Barang tidak ditemukan: ${missing.join(", ")}.` };
        }
        const undoData = await api.executeAssistantAction({
          type: "record_pribadi",
          penerima: action.penerima || "Diambil Adik / Keluarga",
          keterangan: action.note || opts.transcript || "",
          items: resolved,
        });
        const summary = `${action.penerima || "Pribadi"}: ${resolved.map((x) => `${x.product.name} x${x.qty}`).join(", ")}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(`Tercatat pribadi (${action.penerima || "Keluarga"})`, logId);
        return { ok: true, logId, message: `Pengambilan pribadi tersimpan: ${summary}.` };
      }

      if (action.type === "add_wallet_tx") {
        const w = matchWallet(action.walletId, action.walletName, wallets);
        const toW = action.kind === "transfer" ? matchWallet(action.toWalletId, action.toWalletName, wallets) : null;
        const amount = Math.round(Number(action.amount) || 0);
        if (!w || amount <= 0) {
          return { ok: false, message: "Dompet atau nominal belum valid." };
        }
        const undoData = await api.executeAssistantAction({
          type: "add_wallet_tx",
          kind: action.kind || "keluar",
          pocket: action.pocket === "saldo" ? "saldo" : "tunai",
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
        const resolved = normItems.map((it, i) => {
          const a = alloc.rows[i] || { totalPcs: it.totalPcs, hppPerPcs: 0, allocatedTotal: it.lineSubtotal };
          const p = it.forceNew ? null : matchProduct(it.productName || it.spokenName, it.productId, products, aliases);
          const sellPrice = Math.max(0, Math.round(Number(it.suggestedPrice) || 0));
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
        const undoData = await api.executeAssistantAction({
          type: "purchase_stock",
          supplierName: action.supplierName || "",
          items: resolved,
          totalCost: alloc.effectiveTotal,
        });
        const cNew = (undoData && undoData.createdCount) || resolved.filter((r) => !r.product).length;
        const cUpd = (undoData && undoData.updatedCount) || resolved.filter((r) => r.product).length;
        const parts = [];
        if (cNew > 0) parts.push(`${cNew} produk baru`);
        if (cUpd > 0) parts.push(`${cUpd} stok ditambah`);
        const summary = `Belanja ${parts.join(", ") || `${resolved.length} item`}${action.supplierName ? ` (${action.supplierName})` : ""}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary} • Total ${fmtRp(alloc.effectiveTotal)} tersimpan!` };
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

      let chain = orderProviders(providers, cooldowns);
      if (audioBase64) {
        // Only server endpoint supports direct raw WebM/Ogg audio transcription
        const serverOnly = chain.filter((p) => p.type === "server");
        if (serverOnly.length) chain = serverOnly;
      }
      if (!chain.length) {
        setOrbState("idle");
        setErrorMsg("Belum ada provider AI aktif. Aktifkan minimal 1 provider di tab Router.");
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
              ? "Respons AI terlalu lama (>12 detik). Coba ulangi atau tambah provider cadangan di tab Router."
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
          if (act.type === "add_to_cart" || act.type === "check_info" || act.type === "learn_alias") {
            const execRes = await executeAction(act, { transcript: data.transcript, source: "web" });
            autoResults.push({ ...act, ...execRes });
          } else {
            const normalizedDraft = act.type === "purchase_stock"
              ? {
                  ...act,
                  items: normalizePurchaseDraftItems(act.items),
                  totalCost: Math.max(0, Math.round(Number(act.totalCost) || 0)),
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
        const infoItems = autoResults.filter((r) => r.type === "check_info" && r.ok);
        const blockedItems = autoResults.filter((r) => r.blocked);
        const infoCards = infoItems.map((r) => r.card).filter(Boolean);
        const infoReplies = infoItems.map((r) => r.message).filter(Boolean);
        if (infoReplies.length) finalReply = infoReplies.join("\n");
        else if (blockedItems.length) finalReply = blockedItems[0].message || "Perlu izin/PIN Bos dulu untuk melihat data ini.";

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
                              items: normalizePurchaseDraftItems(cur.items).map((x, ix) => (ix === ri ? { ...x, productName: val, spokenName: val } : x)),
                            }));
                          },
                          style: { ...inputMini, fontWeight: 700, flex: 1, minWidth: 0 },
                        })
                      : h("div", { style: { flex: 1, minWidth: 0 } },
                          h("div", { style: { fontWeight: 700, fontSize: 12.5 } }, it.productName),
                          it.shopName ? h("div", { style: { fontSize: 10, color: "#64748B", marginTop: 1 } }, it.shopName) : null,
                        ),
                    h("span", {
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
              h("div", { style: { background: "#EEF4F2", borderRadius: 10, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 5 } },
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

        d.type === "record_pribadi" && Array.isArray(d.items) && d.items.length > 0
          ? h("div", { style: { marginTop: 6, padding: "6px 8px", borderRadius: 8, background: "#F3F7F6", fontSize: 11.5, color: "#334745", display: "flex", flexDirection: "column", gap: 3 } },
              d.items.map((it, k) => {
                const p = matchProduct(it.productName || it.spokenName, it.productId, productsList, aliases);
                const qty = Math.max(1, Math.round(Number(it.qty) || 1));
                const price = p ? Number(p.price) || 0 : 0;
                const hpp = p ? Number(p.hpp) || 0 : 0;
                return h("div", { key: k, style: { display: "flex", justifyContent: "space-between", gap: 8 } },
                  h("span", { style: { fontWeight: 600 } }, p ? `${p.name} ×${qty}` : `${it.spokenName || it.productName || "Barang"} ×${qty} (belum cocok)`),
                  p ? h("span", { style: { color: "#1F5E5B", fontWeight: 700, whiteSpace: "nowrap" } }, `${fmtRp(price * qty)}${isBos && hpp > 0 ? ` · HPP ${fmtRp(hpp)}` : ""}`) : null,
                );
              }),
              d.penerima ? h("div", { style: { fontSize: 11, color: "#556664", marginTop: 2 } }, `Penerima: ${d.penerima}`) : null,
            )
          : null,
        d.type === "add_wallet_tx" && (Number(d.amount) > 0 || d.walletName || d.kind)
          ? h("div", { style: { marginTop: 6, padding: "6px 8px", borderRadius: 8, background: "#F3F7F6", fontSize: 11.5, color: "#334745", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 } },
              h("span", { style: { fontWeight: 700, color: d.kind === "masuk" ? "#15803D" : d.kind === "transfer" ? "#1D4ED8" : "#B91C1C" } },
                `${d.kind === "masuk" ? "Masuk" : d.kind === "transfer" ? "Transfer" : "Keluar"} · ${d.pocket === "saldo" ? "Saldo" : "Tunai"}${d.walletName ? ` · ${d.walletName}` : ""}`,
              ),
              Number(d.amount) > 0 ? h("span", { style: { fontWeight: 800, color: "#123D3B" } }, fmtRp(d.amount)) : null,
            )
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
                : h("button", {
                    type: "button",
                    disabled: Boolean(savingDraftKeys[`${msg.id}:${d.idx}`]),
                    onClick: () => confirmDraft(msg.id, d.idx),
                    style: {
                      flex: 1,
                      padding: "8px 10px",
                      borderRadius: 8,
                      border: "none",
                      background: savingDraftKeys[`${msg.id}:${d.idx}`] ? "#64748B" : "#1F5E5B",
                      color: "#fff",
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: savingDraftKeys[`${msg.id}:${d.idx}`] ? "not-allowed" : "pointer",
                      opacity: savingDraftKeys[`${msg.id}:${d.idx}`] ? 0.85 : 1,
                    },
                  }, savingDraftKeys[`${msg.id}:${d.idx}`] ? "Menyimpan..." : (isBatch ? `Simpan Semua (${batchNorm.length} item)` : "Simpan")),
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

            // Sub-tabs + Telegram pull pill
            h("div", { style: { display: "flex", alignItems: "center", gap: 3, padding: "6px 8px", background: "#fff", borderBottom: "1px solid #DCE5E2", flexShrink: 0, overflowX: "auto" } },
              [["chat", "Obrolan"], ["router", `Router (${providers.filter((p) => p.enabled).length})`], ["log", `Riwayat`], ["alias", `Alias`]].map(([id, label]) =>
                h("button", {
                  key: id,
                  type: "button",
                  onClick: () => setSubTab(id),
                  style: {
                    padding: "6px 9px",
                    borderRadius: 8,
                    border: "none",
                    background: subTab === id ? "#E8F3F1" : "transparent",
                    color: subTab === id ? "#1F5E5B" : "#556664",
                    fontSize: 11.5,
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
                    ? h("div", { style: { textAlign: "center", color: "#6B7280", fontSize: 12.5, padding: 16 } }, "Belum ada alias tersimpan. Tambahkan di atas atau lewat perintah suara.")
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

            // === TAB: ROUTER API & FAILOVER (ala 9Router) ===
            subTab === "router"
              ? h("div", { className: "aw-ai-scroll", style: { flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 } },
                  h("div", { style: { background: "#E8F3F1", border: "1px solid #BFD7D3", borderRadius: 12, padding: "9px 11px", fontSize: 12, color: "#123D3B", lineHeight: 1.45 } },
                    h("strong", null, "Auto-Failover ala 9Router: "),
                    "Asisten mencoba provider dari urutan paling atas. Jika kena limit (429), timeout, atau sedang dibuka di GitHub tanpa server, otomatis langsung pindah ke provider berikutnya.",
                  ),
                  providers.map((p, idx) => {
                    const cooling = cooldowns[p.id] && cooldowns[p.id] > Date.now();
                    const testInfo = provTestResult[p.id];
                    return h("div", { key: p.id, style: { background: "#fff", borderRadius: 12, border: `1px solid ${cooling ? "#FCD34D" : "#DCE5E2"}`, padding: "10px 11px", opacity: p.enabled ? 1 : 0.6 } },
                      h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 } },
                        h("div", { style: { minWidth: 0, flex: 1 } },
                          h("div", { style: { fontSize: 13, fontWeight: 800, color: "#123D3B", display: "flex", alignItems: "center", gap: 5 } },
                            h("span", { style: { fontSize: 10.5, background: "#E8F3F1", color: "#1F5E5B", padding: "1px 5px", borderRadius: 6 } }, `#${idx + 1}`),
                            h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, p.name),
                          ),
                          h("div", { style: { fontSize: 11, color: "#64748B", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                            p.type === "server" ? "Bawaan AI Studio · Gemini 3.5 Flash Lite (~1.2d)" : `${p.model || "auto"} · ${p.baseUrl || ""}`,
                          ),
                        ),
                        cooling ? h("span", { style: { fontSize: 10, fontWeight: 800, background: "#FEF3C7", color: "#92400E", padding: "2px 6px", borderRadius: 99 } }, "Cooldown") : null,
                      ),
                      h("div", { style: { display: "flex", gap: 5, marginTop: 8, flexWrap: "wrap" } },
                        h("button", {
                          type: "button",
                          onClick: () => {
                            const next = providers.map((x) => (x.id === p.id ? { ...x, enabled: !x.enabled } : x));
                            persistProviders(next);
                          },
                          style: { border: "1px solid #CBD9D6", background: p.enabled ? "#DCFCE7" : "#F3F4F6", color: p.enabled ? "#166534" : "#4B5563", borderRadius: 7, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                        }, p.enabled ? "Aktif" : "Mati"),
                        h("button", {
                          type: "button",
                          onClick: async () => {
                            setProvTestResult((prev) => ({ ...prev, [p.id]: { ok: null, msg: "Mengetes..." } }));
                            const ctrl = new AbortController();
                            const tm = setTimeout(() => ctrl.abort(), 9000);
                            const t0 = Date.now();
                            try {
                              const r = await callSingleProvider(p, {
                                text: "Balas JSON singkat: ok",
                                ctx: { storeName: "AW Store", mode: "karyawan", products: [], wallets: [] },
                                history: [],
                              }, ctrl.signal);
                              clearTimeout(tm);
                              setProvTestResult((prev) => ({ ...prev, [p.id]: { ok: true, msg: `Cepat! ${r.latencyMs || (Date.now() - t0)} ms` } }));
                            } catch (e) {
                              clearTimeout(tm);
                              setProvTestResult((prev) => ({ ...prev, [p.id]: { ok: false, msg: e && e.name === "AbortError" ? "Timeout (>9d)" : (e && e.message) || "Gagal" } }));
                            }
                          },
                          style: { border: "1px solid #1F5E5B", background: "#fff", color: "#1F5E5B", borderRadius: 7, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                        }, "Tes"),
                        idx > 0
                          ? h("button", {
                              type: "button",
                              onClick: () => {
                                const next = providers.slice();
                                const tmp = next[idx - 1]; next[idx - 1] = next[idx]; next[idx] = tmp;
                                persistProviders(next);
                              },
                              "aria-label": "Naikkan prioritas",
                              style: { border: "1px solid #CBD9D6", background: "#fff", color: "#374151", borderRadius: 7, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                            }, "↑")
                          : null,
                        idx < providers.length - 1
                          ? h("button", {
                              type: "button",
                              onClick: () => {
                                const next = providers.slice();
                                const tmp = next[idx + 1]; next[idx + 1] = next[idx]; next[idx] = tmp;
                                persistProviders(next);
                              },
                              "aria-label": "Turunkan prioritas",
                              style: { border: "1px solid #CBD9D6", background: "#fff", color: "#374151", borderRadius: 7, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                            }, "↓")
                          : null,
                        p.type !== "server"
                          ? h("button", {
                              type: "button",
                              onClick: () => persistProviders(providers.filter((x) => x.id !== p.id)),
                              style: { marginLeft: "auto", border: "none", background: "#FEE2E2", color: "#991B1B", borderRadius: 7, padding: "4px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                            }, "Hapus")
                          : null,
                      ),
                      testInfo
                        ? h("div", { style: { marginTop: 6, fontSize: 11, fontWeight: 700, color: testInfo.ok === true ? "#166534" : testInfo.ok === false ? "#991B1B" : "#4B6361" } }, testInfo.msg)
                        : null,
                    );
                  }),
                  // Add external provider form
                  h("div", { style: { background: "#fff", borderRadius: 12, border: "1px solid #DCE5E2", padding: 11 } },
                    h("div", { style: { fontSize: 12.5, fontWeight: 800, color: "#123D3B", marginBottom: 6 } }, "Tambah Provider / Router Cadangan"),
                    h("div", { style: { display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 } },
                      ROUTER_PRESETS.map((pr) =>
                        h("button", {
                          key: pr.label,
                          type: "button",
                          onClick: () => {
                            setNewProvName(pr.name);
                            setNewProvUrl(pr.baseUrl);
                            setNewProvModel(pr.model);
                          },
                          style: { padding: "4px 8px", borderRadius: 99, border: "1px solid #CBD9D6", background: newProvName === pr.name ? "#1F5E5B" : "#F5F6F1", color: newProvName === pr.name ? "#fff" : "#1F5E5B", fontSize: 11, fontWeight: 700, cursor: "pointer" },
                        }, pr.label),
                      ),
                    ),
                    h("input", {
                      value: newProvName,
                      onChange: (e) => setNewProvName(e.target.value),
                      placeholder: "Nama provider (mis. OpenRouter / Groq / 9Router)",
                      style: { width: "100%", boxSizing: "border-box", padding: "7px 9px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12, marginBottom: 6 },
                    }),
                    h("input", {
                      value: newProvUrl,
                      onChange: (e) => setNewProvUrl(e.target.value),
                      placeholder: "Endpoint URL (.../v1/chat/completions)",
                      style: { width: "100%", boxSizing: "border-box", padding: "7px 9px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12, marginBottom: 6 },
                    }),
                    h("input", {
                      value: newProvModel,
                      onChange: (e) => setNewProvModel(e.target.value),
                      placeholder: "Model (mis. openrouter/free, llama-3.3-70b-versatile)",
                      style: { width: "100%", boxSizing: "border-box", padding: "7px 9px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12, marginBottom: 6 },
                    }),
                    h("input", {
                      type: "password",
                      value: newProvKey,
                      onChange: (e) => setNewProvKey(e.target.value),
                      placeholder: "API Key (opsional untuk 9Router lokal)",
                      style: { width: "100%", boxSizing: "border-box", padding: "7px 9px", borderRadius: 8, border: "1px solid #CBD9D6", fontSize: 12, marginBottom: 8 },
                    }),
                    h("button", {
                      type: "button",
                      onClick: () => {
                        if (!newProvName.trim() || !newProvUrl.trim()) {
                          setErrorMsg("Isi nama dan URL endpoint provider terlebih dahulu.");
                          return;
                        }
                        const item = {
                          id: `prov_${Date.now()}`,
                          name: newProvName.trim(),
                          type: "openai",
                          baseUrl: newProvUrl.trim(),
                          model: newProvModel.trim() || "auto",
                          apiKey: newProvKey.trim(),
                          enabled: true,
                        };
                        persistProviders(providers.concat([item]));
                        setNewProvKey("");
                        setErrorMsg("");
                      },
                      style: { width: "100%", padding: "8px 12px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 700, fontSize: 12.5, cursor: "pointer" },
                    }, "Tambahkan ke Antrean Failover"),
                    h("div", { style: { marginTop: 7, fontSize: 10.5, color: "#64748B", lineHeight: 1.4 } },
                      "Catatan: kunci eksternal disimpan hanya di browser perangkat ini untuk failover/GitHub mandiri. Pakai khusus tablet pribadi toko.",
                    ),
                  ),
                )
              : null,
          )
        : null,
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
})();
