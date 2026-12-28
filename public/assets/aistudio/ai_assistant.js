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
{"transcript":"...","replyText":"maks 2 kalimat","clarifyQuestion":"","needsOwnerPin":false,"actions":[{"type":"add_to_cart|record_pribadi|add_wallet_tx|adjust_wallet|purchase_stock|create_product|update_product_price|add_note|check_info|delete_tx|learn_alias","summary":"...","items":[{"productId":"","spokenName":"","productName":"","qty":1,"unitCost":0}],"penerima":"","kind":"keluar","pocket":"tunai","walletId":"","walletName":"","amount":0,"category":"","note":"","infoTopic":"","productQuery":"","targetCash":0,"targetDigital":0}]}
ATURAN: cocokkan salah ucap suara ke PRODUK/ALIAS terdekat. 1 kalimat boleh multi-action. "25rb"=25000, "1,5jt"=1500000. Jika MODE=KARYAWAN dan diminta hapus/saldo/stok/harga/profit -> needsOwnerPin:true.`;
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
      return action.infoTopic === "profit" || action.infoTopic === "wallets" || action.infoTopic === "daily_recap";
    }
    return false;
  }

  function fmtRp(n) {
    const val = Math.round(Number(n) || 0);
    const sign = val < 0 ? "-" : "";
    return `${sign}Rp ${Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
  }

  function compressImageToBase64(file, maxDim = 1280, quality = 0.78) {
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
    const [muted, setMuted] = useState(() => loadStoredJson(MUTE_KEY, false));
    const [inputText, setInputText] = useState("");
    const [pendingImage, setPendingImage] = useState(null); // { dataUrl, base64, mimeType }
    const [messages, setMessages] = useState([]);
    const [errorMsg, setErrorMsg] = useState("");
    const [recording, setRecording] = useState(false);
    const [recordSec, setRecordSec] = useState(0);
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

    const mediaRecRef = useRef(null);
    const mediaChunksRef = useRef([]);
    const mediaStreamRef = useRef(null);
    const recTimerRef = useRef(null);
    const speechRecRef = useRef(null);
    const speechTextRef = useRef("");
    const abortRef = useRef(null);
    const audioElRef = useRef(null);
    const fileInputRef = useRef(null);
    const scrollEndRef = useRef(null);
    const dragRef = useRef(null);
    const undoTimerRef = useRef(null);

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
            if (Array.isArray(arr)) setAuditLog(arr);
          } catch (e) {}
        }
      }).catch(() => {});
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
      setAuditLog((prev) => {
        const next = [entry, ...prev].slice(0, 80);
        try {
          if (window.storage && window.storage.set) {
            window.storage.set(LOG_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
          }
        } catch (e) {}
        return next;
      });
    }, []);

    const markLogUndone = useCallback(async (logId) => {
      setAuditLog((prev) => {
        const next = prev.map((it) => (it.id === logId ? { ...it, undone: true } : it));
        try {
          if (window.storage && window.storage.set) {
            window.storage.set(LOG_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
          }
        } catch (e) {}
        return next;
      });
    }, []);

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

    // Check Telegram status & sync store catalog softly every 15s when connected
    useEffect(() => {
      let alive = true;
      const syncTg = async () => {
        if (!online) return;
        try {
          const r = await fetch("/api/telegram/status");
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

    const stopSpeech = useCallback(() => {
      if (audioElRef.current) {
        try { audioElRef.current.pause(); audioElRef.current.src = ""; } catch (e) {}
        audioElRef.current = null;
      }
      if (typeof window !== "undefined" && window.speechSynthesis) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
      setOrbState((st) => (st === "speaking" ? "idle" : st));
    }, []);

    const speakWithBrowserFallback = useCallback((text) => {
      if (typeof window === "undefined" || !window.speechSynthesis || !text) {
        setOrbState("idle");
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(String(text).slice(0, 260));
        utter.lang = "id-ID";
        utter.rate = 1.06;
        const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
        const idVoice = voices.find((v) => /id[-_]ID/i.test(v.lang)) || voices.find((v) => /^id/i.test(v.lang));
        if (idVoice) utter.voice = idVoice;
        utter.onend = () => setOrbState("idle");
        utter.onerror = () => setOrbState("idle");
        setOrbState("speaking");
        window.speechSynthesis.speak(utter);
      } catch (e) {
        setOrbState("idle");
      }
    }, []);

    const speakReply = useCallback(async (text) => {
      if (muted || !text) return;
      const serverCooling = cooldowns["server-aw"] && cooldowns["server-aw"] > Date.now();
      if (!online || serverCooling) {
        speakWithBrowserFallback(text);
        return;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5500);
      try {
        setOrbState("speaking");
        const r = await fetch("/api/assistant/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!r.ok) {
          speakWithBrowserFallback(text);
          return;
        }
        const data = await r.json();
        if (!data || !data.audioBase64) {
          speakWithBrowserFallback(text);
          return;
        }
        const audio = new Audio(`data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`);
        audioElRef.current = audio;
        audio.onended = () => setOrbState("idle");
        audio.onerror = () => speakWithBrowserFallback(text);
        await audio.play().catch(() => speakWithBrowserFallback(text));
      } catch (e) {
        clearTimeout(timer);
        speakWithBrowserFallback(text);
      }
    }, [muted, online, cooldowns, speakWithBrowserFallback]);

    const toggleMute = () => {
      setMuted((prev) => {
        const next = !prev;
        try { window.localStorage.setItem(MUTE_KEY, JSON.stringify(next)); } catch (e) {}
        if (next) stopSpeech();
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
        const infoText = api.answerInfoQuery ? api.answerInfoQuery(action, isBos, aliases) : "Info belum tersedia.";
        return { ok: true, message: infoText };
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
        const resolved = (action.items || []).map((it) => {
          const p = matchProduct(it.productName || it.spokenName, it.productId, products, aliases);
          return {
            product: p,
            spokenName: it.spokenName || it.productName || "Barang",
            qty: Math.max(1, Math.round(Number(it.qty) || 1)),
            unitCost: Math.round(Number(it.unitCost) || 0),
            updateSellPrice: Boolean(opts.updateSellPriceMap && it.idx !== undefined && opts.updateSellPriceMap[it.idx]),
            suggestedPrice: it.suggestedPrice ? Math.round(Number(it.suggestedPrice)) : null,
          };
        });
        const undoData = await api.executeAssistantAction({
          type: "purchase_stock",
          supplierName: action.supplierName || "",
          items: resolved,
          totalCost: Math.round(Number(action.totalCost) || 0),
        });
        const summary = `Belanja ${resolved.length} item${action.supplierName ? ` (${action.supplierName})` : ""}`;
        await appendLog({ ...baseLog, summary, undoData });
        showUndoBanner(summary, logId);
        return { ok: true, logId, message: `${summary} berhasil masuk stok & kas!` };
      }

      if (action.type === "create_product" || action.type === "update_product_price") {
        const undoData = await api.executeAssistantAction({
          ...action,
          product: action.type === "update_product_price"
            ? matchProduct(action.productName || action.spokenAlias, action.productId, products, aliases)
            : null,
        });
        await appendLog({ ...baseLog, undoData });
        showUndoBanner(action.summary || "Produk diperbarui", logId);
        return { ok: true, logId, message: `${action.summary || "Produk"} tersimpan.` };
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
        const resp = await fetch("/api/assistant/command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: payload.text || "",
            audioBase64: payload.audioBase64 || undefined,
            audioMimeType: payload.audioMimeType || undefined,
            imageBase64: payload.imageBase64 || undefined,
            imageMimeType: payload.imageMimeType || undefined,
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

      const sysPrompt = buildCompactClientSysPrompt(payload.ctx);
      const userText = [
        payload.history && payload.history.length
          ? "Konteks:\n" + payload.history.map((m) => `${m.role === "user" ? "U" : "A"}: ${m.text}`).join("\n")
          : "",
        payload.text ? `Perintah: ${payload.text}` : payload.imageBase64 ? "Baca foto nota/produk ini." : "",
      ].filter(Boolean).join("\n\n");

      const userContent = payload.imageBase64
        ? [
            { type: "text", text: userText || "Baca foto nota/produk ini." },
            { type: "image_url", image_url: { url: `data:${payload.imageMimeType || "image/jpeg"};base64,${payload.imageBase64}` } },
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
    const sendCommand = useCallback(async ({ text, audioBase64, audioMimeType, imageObj }) => {
      if (!online) {
        setErrorMsg("Internet sedang putus. Asisten butuh koneksi sebentar — kasir manual tetap bisa dipakai normal.");
        return;
      }
      setErrorMsg("");
      const userBubble = {
        id: `u_${Date.now()}`,
        role: "user",
        text: text || (audioBase64 ? "Perintah suara..." : "Foto dilampirkan"),
        hasAudio: Boolean(audioBase64),
        imageUrl: imageObj ? imageObj.dataUrl : null,
      };
      setMessages((prev) => [...prev, userBubble]);
      setInputText("");
      setPendingImage(null);
      setOrbState("thinking");

      const ctx = api.getContextSnapshot ? api.getContextSnapshot(aliases, false) : {};
      const history = messages.slice(-4).map((m) => ({ role: m.role, text: m.text || "" }));
      const payload = {
        text: text || "",
        audioBase64: audioBase64 || undefined,
        audioMimeType: audioMimeType || undefined,
        imageBase64: imageObj ? imageObj.base64 : undefined,
        imageMimeType: imageObj ? imageObj.mimeType : undefined,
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
          const timeoutMs = audioBase64 || imageObj ? 18000 : 12000;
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
            drafts.push({
              ...act,
              idx: i,
              status: "pending",
              locked: !isBos && isBossAction(act, ctx.wallets || []),
            });
          }
        }

        let finalReply = data.replyText || "Siap!";
        const infoReplies = autoResults.filter((r) => r.type === "check_info" && r.ok).map((r) => r.message);
        if (infoReplies.length) finalReply = infoReplies.join("\n");

        const assistantBubble = {
          id: msgId,
          role: "assistant",
          text: finalReply,
          clarifyQuestion: data.clarifyQuestion || "",
          needsOwnerPin: Boolean(data.needsOwnerPin) || drafts.some((d) => d.locked),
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

    // Confirm a single draft card
    const confirmDraft = async (msgId, draftIdx) => {
      const targetMsg = messages.find((m) => m.id === msgId);
      if (!targetMsg) return;
      const draft = (targetMsg.drafts || []).find((d) => d.idx === draftIdx);
      if (!draft || draft.status !== "pending") return;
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

    // Voice Input: Mode Cepat (live SpeechRecognition id-ID) + Mode Audio HD (MediaRecorder -> Gemini Transcribe)
    const stopRecording = useCallback(() => {
      if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null; }
      const srec = speechRecRef.current;
      if (srec) {
        try { srec.stop(); } catch (e) {}
        speechRecRef.current = null;
        setRecording(false);
        return;
      }
      const rec = mediaRecRef.current;
      if (rec && rec.state !== "inactive") {
        try { rec.stop(); } catch (e) {}
      }
      setRecording(false);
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
      setErrorMsg("");

      // Mode Cepat: live Indonesian SpeechRecognition -> shows words directly in box, ultra-fast & works with ALL routers!
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (voiceMode === "fast" && SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.lang = "id-ID";
          rec.interimResults = true;
          rec.continuous = false;
          rec.maxAlternatives = 1;
          speechTextRef.current = "";
          speechRecRef.current = rec;
          rec.onresult = (ev) => {
            let transcript = "";
            for (let i = 0; i < ev.results.length; i++) {
              transcript += ev.results[i][0].transcript + " ";
            }
            const clean = transcript.trim();
            speechTextRef.current = clean;
            setInputText(clean);
          };
          rec.onerror = (ev) => {
            if (ev.error === "not-allowed") {
              setErrorMsg("Izin mikrofon ditolak di browser ini.");
            } else if (ev.error === "no-speech") {
              setErrorMsg("Suara belum terdengar. Coba bicara lebih jelas.");
            } else {
              setErrorMsg("Gagal menangkap suara. Coba ganti mode ke HD atau ketik.");
            }
            speechRecRef.current = null;
            setRecording(false);
            setOrbState("idle");
            if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null; }
          };
          rec.onend = () => {
            speechRecRef.current = null;
            setRecording(false);
            if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null; }
            const finalText = (speechTextRef.current || "").trim();
            speechTextRef.current = "";
            if (finalText) {
              sendCommand({ text: finalText, imageObj: pendingImage || undefined });
            } else {
              setOrbState("idle");
            }
          };
          setRecording(true);
          setRecordSec(0);
          setOrbState("listening");
          recTimerRef.current = setInterval(() => setRecordSec((s) => s + 1), 1000);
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
          const mime = rec.mimeType || preferredMime || "audio/webm";
          const blob = new Blob(mediaChunksRef.current, { type: mime });
          if (blob.size < 600) {
            setOrbState("idle");
            setErrorMsg("Suara terlalu pendek. Coba tekan mic dan bicara jelas ya.");
            return;
          }
          const b64 = await blobToBase64(blob);
          await sendCommand({
            text: inputText.trim() || undefined,
            audioBase64: b64,
            audioMimeType: mime,
            imageObj: pendingImage || undefined,
          });
        };
        rec.start();
        setRecording(true);
        setRecordSec(0);
        setOrbState("listening");
        recTimerRef.current = setInterval(() => setRecordSec((s) => s + 1), 1000);
      } catch (e) {
        setOrbState("idle");
        setErrorMsg("Izin mikrofon ditolak atau tidak tersedia di perangkat ini.");
      }
    };

    const handlePickImage = async (file) => {
      if (!file) return;
      try {
        const compressed = await compressImageToBase64(file);
        setPendingImage(compressed);
        setErrorMsg("");
      } catch (e) {
        setErrorMsg(e && e.message ? e.message : "Gagal memproses foto.");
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
      const showPriceJump = d.type === "purchase_stock" && Array.isArray(d.items)
        ? d.items.filter((it) => {
            const p = matchProduct(it.productName || it.spokenName, it.productId, productsList, aliases);
            return p && p.hpp > 0 && it.unitCost > p.hpp * 1.05;
          })
        : [];
      return h(
        "div",
        {
          key: d.idx,
          style: {
            marginTop: 8,
            padding: "10px 12px",
            borderRadius: 12,
            border: `1px solid ${isSaved ? "#86EFAC" : d.locked ? "#FCD34D" : "#D6E2DF"}`,
            background: isSaved ? "#F0FDF4" : isCancelled ? "#F3F4F6" : d.locked ? "#FFFBEB" : "#FFFFFF",
            opacity: isCancelled ? 0.6 : 1,
          },
        },
        h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 } },
          h("span", { style: { fontSize: 11, fontWeight: 800, color: isSaved ? "#15803D" : d.locked ? "#92400E" : "#1F5E5B", textTransform: "uppercase", letterSpacing: 0.3 } }, ActionLabel(d.type)),
          isSaved ? h("span", { style: { fontSize: 11, fontWeight: 700, color: "#15803D" } }, "Tersimpan") : null,
          isCancelled ? h("span", { style: { fontSize: 11, color: "#6B7280" } }, "Dibatalkan") : null,
        ),
        h("div", { style: { fontSize: 13.5, fontWeight: 700, color: "#1E2A2A", marginTop: 4 } }, d.summary),
        (d.cashBreakdown || d.digitalBreakdown) ? h("div", { style: { fontSize: 11.5, color: "#4B6361", marginTop: 3 } },
          [d.cashBreakdown ? `Tunai: ${d.cashBreakdown}` : "", d.digitalBreakdown ? `Digital: ${d.digitalBreakdown}` : ""].filter(Boolean).join(" • "),
        ) : null,
        showPriceJump.length > 0 && d.status === "pending" ? h("div", { style: { marginTop: 6, padding: "6px 8px", borderRadius: 8, background: "#FEF3C7", fontSize: 11.5, color: "#92400E" } },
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
        d.resultMsg ? h("div", { style: { fontSize: 11.5, color: "#4B6361", marginTop: 4 } }, d.resultMsg) : null,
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
                    onClick: () => confirmDraft(msg.id, d.idx),
                    style: { flex: 1, padding: "7px 10px", borderRadius: 8, border: "none", background: "#1F5E5B", color: "#fff", fontSize: 12.5, fontWeight: 700, cursor: "pointer" },
                  }, "Simpan"),
              h("button", {
                type: "button",
                onClick: () => cancelDraft(msg.id, d.idx),
                style: { padding: "7px 12px", borderRadius: 8, border: "1px solid #D6E2DF", background: "#fff", color: "#4B6361", fontSize: 12.5, fontWeight: 600, cursor: "pointer" },
              }, "Batal"),
            )
          : null,
      );
    };

    return h(
      React.Fragment,
      null,
      // Undo toast (10s)
      undoToast
        ? h("div", {
            className: "aw-ai-slide",
            style: {
              position: "fixed",
              bottom: open ? (isNarrow ? "87vh" : 20) : orbPos.bottom + 72,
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
            className: "aw-ai-slide",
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
                onClick: toggleMute,
                "aria-label": muted ? "Aktifkan suara balasan" : "Matikan suara balasan",
                title: muted ? "Suara balasan mati" : "Suara balasan aktif",
                style: {
                  border: "1px solid rgba(255,255,255,0.28)", background: muted ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.16)",
                  color: "#fff", borderRadius: 8, padding: "5px 8px", fontSize: 11, fontWeight: 700, cursor: "pointer",
                },
              }, muted ? "Mute" : "Suara"),
              h("button", {
                type: "button",
                onClick: () => { stopSpeech(); if (recording) stopRecording(); setOpen(false); },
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

            // Error notice
            errorMsg
              ? h("div", { style: { background: "#FEF2F2", color: "#991B1B", borderBottom: "1px solid #FECACA", padding: "7px 12px", fontSize: 12, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexShrink: 0 } },
                  h("span", null, errorMsg),
                  h("button", { type: "button", onClick: () => setErrorMsg(""), style: { border: "none", background: "none", color: "#991B1B", fontWeight: 800, cursor: "pointer" } }, "×"),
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
                              onClick: () => fileInputRef.current && fileInputRef.current.click(),
                              style: { padding: "6px 10px", borderRadius: 999, border: "1px solid #F59E0B", background: "#FFFBEB", color: "#92400E", fontSize: 12, fontWeight: 700, cursor: "pointer" },
                            }, "Foto Nota / Barang"),
                          ),
                        )
                      : null,

                    messages.map((m) =>
                      m.role === "user"
                        ? h("div", { key: m.id, style: { alignSelf: "flex-end", maxWidth: "85%", background: "#1F5E5B", color: "#fff", borderRadius: "14px 14px 4px 14px", padding: "8px 12px", fontSize: 13, lineHeight: 1.45 } },
                            m.imageUrl ? h("img", { src: m.imageUrl, alt: "Foto", style: { width: "100%", maxHeight: 160, objectFit: "cover", borderRadius: 8, marginBottom: 6 } }) : null,
                            m.hasAudio ? h("span", { style: { fontSize: 10.5, background: "rgba(255,255,255,0.2)", padding: "1px 6px", borderRadius: 99, marginRight: 6, fontWeight: 700 } }, "SUARA") : null,
                            m.text,
                          )
                        : h("div", { key: m.id, style: { alignSelf: "flex-start", maxWidth: "94%", width: (m.drafts && m.drafts.length) ? "94%" : "auto", background: "#fff", color: "#1E2A2A", border: "1px solid #DCE5E2", borderRadius: "14px 14px 14px 4px", padding: "9px 12px", fontSize: 13, lineHeight: 1.45 } },
                            h("div", { style: { whiteSpace: "pre-line" } }, m.text),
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
                            (m.metaProvider || m.metaLatencyMs > 0)
                              ? h("div", { style: { marginTop: 6, fontSize: 10.5, color: "#64748B", display: "flex", alignItems: "center", gap: 6 } },
                                  m.metaProvider ? h("span", { style: { background: "#F1F5F4", color: "#1F5E5B", padding: "1px 6px", borderRadius: 99, fontWeight: 700 } }, m.metaProvider) : null,
                                  m.metaLatencyMs > 0 ? h("span", null, `${(m.metaLatencyMs / 1000).toFixed(1)}d`) : null,
                                )
                              : null,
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

                  // Pending photo preview strip
                  pendingImage
                    ? h("div", { style: { padding: "6px 12px", background: "#E8F3F1", display: "flex", alignItems: "center", gap: 8, borderTop: "1px solid #CBD9D6", flexShrink: 0 } },
                        h("img", { src: pendingImage.dataUrl, alt: "Pratinjau", style: { width: 42, height: 42, objectFit: "cover", borderRadius: 8 } }),
                        h("div", { style: { flex: 1, fontSize: 12, color: "#123D3B", fontWeight: 600 } }, "Foto siap dikirim. Tambah ketikan/suara atau langsung kirim."),
                        h("button", { type: "button", onClick: () => setPendingImage(null), style: { border: "none", background: "none", fontWeight: 800, color: "#991B1B", cursor: "pointer" } }, "Hapus"),
                      )
                    : null,

                  // Composer
                  h("div", { style: { padding: "9px 10px", background: "#fff", borderTop: "1px solid #DCE5E2", display: "flex", alignItems: "center", gap: 7, flexShrink: 0 } },
                    h("input", {
                      ref: fileInputRef,
                      type: "file",
                      accept: "image/*",
                      capture: "environment",
                      style: { display: "none" },
                      onChange: (e) => {
                        const f = e.target.files && e.target.files[0];
                        if (f) handlePickImage(f);
                        e.target.value = "";
                      },
                    }),
                    h("button", {
                      type: "button",
                      onClick: () => fileInputRef.current && fileInputRef.current.click(),
                      "aria-label": "Foto nota atau barang",
                      style: { width: 40, height: 40, borderRadius: 10, border: "1px solid #CBD9D6", background: "#F5F6F1", color: "#1F5E5B", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, padding: 0 },
                    },
                      h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                        h("path", { d: "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" }),
                        h("circle", { cx: 12, cy: 13, r: 4 }),
                      ),
                    ),
                    h("input", {
                      type: "text",
                      value: inputText,
                      onChange: (e) => setInputText(e.target.value),
                      onKeyDown: (e) => {
                        if (e.key === "Enter" && !e.shiftKey && (inputText.trim() || pendingImage)) {
                          e.preventDefault();
                          sendCommand({ text: inputText.trim(), imageObj: pendingImage || undefined });
                        }
                      },
                      placeholder: recording ? `Merekam suara... ${recordSec}d` : "Ketik perintah / tanya toko...",
                      disabled: recording,
                      style: { flex: 1, minWidth: 0, height: 40, padding: "0 11px", borderRadius: 10, border: "1px solid #CBD9D6", fontSize: 13.5, background: recording ? "#F0FDF4" : "#fff", outline: "none" },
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
                    (inputText.trim() || pendingImage) && !recording
                      ? h("button", {
                          type: "button",
                          onClick: () => sendCommand({ text: inputText.trim(), imageObj: pendingImage || undefined }),
                          style: { height: 40, padding: "0 13px", borderRadius: 10, border: "none", background: "#1F5E5B", color: "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer", flexShrink: 0 },
                        }, "Kirim")
                      : h("button", {
                          type: "button",
                          "data-testid": "ai-mic-btn",
                          onClick: () => (recording ? stopRecording() : startRecording()),
                          "aria-label": recording ? "Hentikan & kirim suara" : "Bicara ke asisten",
                          style: {
                            height: 40,
                            minWidth: 46,
                            padding: "0 12px",
                            borderRadius: 10,
                            border: "none",
                            background: recording ? "#DC2626" : "#1F5E5B",
                            color: "#fff",
                            fontWeight: 800,
                            fontSize: 12.5,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 5,
                            cursor: "pointer",
                            flexShrink: 0,
                          },
                        },
                          recording
                            ? `Stop ${recordSec}s`
                            : h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "#FFFFFF", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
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
