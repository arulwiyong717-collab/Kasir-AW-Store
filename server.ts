import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  runAssistantCommand,
  runManagerDiscussion,
  synthesizeIndonesianSpeech,
  type AssistantRequestContext,
} from "./server/assistantEngine.ts";
import {
  validateTelegramToken,
  maskSecretTail,
} from "./src/utils/assistantLogic.ts";

const PORT = Number(process.env.PORT) || 3000;
const app = express();

app.use(express.json({ limit: "12mb" }));

// --- Security headers sanity & JSON parse error handling ---
app.use((err: Error & { type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err && err.type === "entity.too.large") {
    res.status(413).json({ error: "Ukuran file suara/foto terlalu besar (maksimal 12 MB)." });
    return;
  }
  next(err);
});

app.use("/api/telegram", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (req.get("X-Requested-With") !== "AWStore") {
      res.status(403).json({ error: "Permintaan tidak sah." });
      return;
    }
  }
  next();
});

const ALLOWED_AUDIO_MIME = /^audio\/(webm|ogg|mp4|mpeg|mp3|wav|aac|x-m4a|opus)(;.*)?$/i;
const ALLOWED_IMAGE_MIME = /^image\/(jpeg|jpg|png|webp|heic)(;.*)?$/i;

function cleanMime(mime: string | undefined, fallback: string): string {
  return String(mime || fallback).split(";")[0].trim().toLowerCase();
}

// =============================================================================
// 1) AI ASSISTANT COMMAND ENDPOINT (Voice + Photo + Text -> Structured Actions)
// =============================================================================
app.post("/api/assistant/command", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
    const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64.replace(/^data:[^;]+;base64,/, "") : "";
    const audioMimeType = typeof body.audioMimeType === "string" ? body.audioMimeType : "";
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.replace(/^data:[^;]+;base64,/, "") : "";
    const imageMimeType = typeof body.imageMimeType === "string" ? body.imageMimeType : "";

    const images: Array<{ base64: string; mimeType: string }> = [];
    if (Array.isArray(body.images)) {
      for (const im of body.images.slice(0, 4)) {
        if (!im || typeof im !== "object") continue;
        const b64 = typeof im.base64 === "string" ? im.base64.replace(/^data:[^;]+;base64,/, "") : "";
        const mime = typeof im.mimeType === "string" ? im.mimeType : "image/jpeg";
        if (b64 && ALLOWED_IMAGE_MIME.test(mime)) {
          images.push({ base64: b64, mimeType: cleanMime(mime, "image/jpeg") });
        }
      }
    } else if (imageBase64) {
      if (!ALLOWED_IMAGE_MIME.test(imageMimeType || "image/jpeg")) {
        res.status(400).json({ error: "Format gambar tidak didukung." });
        return;
      }
      images.push({ base64: imageBase64, mimeType: cleanMime(imageMimeType, "image/jpeg") });
    }

    if (!text && !audioBase64 && images.length === 0) {
      res.status(400).json({ error: "Kirim teks, suara, atau foto terlebih dahulu." });
      return;
    }
    if (audioBase64 && !ALLOWED_AUDIO_MIME.test(audioMimeType || "audio/webm")) {
      res.status(400).json({ error: "Format audio tidak didukung." });
      return;
    }

    const rawCtx = body.context && typeof body.context === "object" ? body.context : {};
    const context: AssistantRequestContext = {
      storeName: typeof rawCtx.storeName === "string" ? rawCtx.storeName.slice(0, 80) : "AW Store",
      mode: rawCtx.mode === "bos" ? "bos" : "karyawan",
      currentTab: typeof rawCtx.currentTab === "string" ? rawCtx.currentTab.slice(0, 40) : "kasir",
      products: Array.isArray(rawCtx.products) ? rawCtx.products.slice(0, 300) : [],
      wallets: rawCtx.mode === "bos" && Array.isArray(rawCtx.wallets) ? rawCtx.wallets.slice(0, 50) : [],
      aliases: rawCtx.aliases && typeof rawCtx.aliases === "object" ? rawCtx.aliases : {},
      staffNames: Array.isArray(rawCtx.staffNames) ? rawCtx.staffNames.slice(0, 30) : [],
      suppliers: Array.isArray(rawCtx.suppliers) ? rawCtx.suppliers.slice(0, 60) : [],
      todayStats: rawCtx.todayStats && typeof rawCtx.todayStats === "object" ? rawCtx.todayStats : undefined,
      recentPribadi: Array.isArray(rawCtx.recentPribadi) ? rawCtx.recentPribadi.slice(0, 20) : [],
    };

    const history = Array.isArray(body.history)
      ? body.history
          .slice(-6)
          .filter((m: unknown) => m && typeof m === "object")
          .map((m: { role?: string; text?: string }) => ({
            role: (m.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
            text: String(m.text || "").slice(0, 500),
          }))
      : [];

    const result = await runAssistantCommand({
      text,
      audioBase64: audioBase64 || undefined,
      audioMimeType: audioBase64 ? cleanMime(audioMimeType, "audio/webm") : undefined,
      imageBase64: images[0]?.base64,
      imageMimeType: images[0]?.mimeType,
      images,
      history,
      context,
    });

    res.json(result);
  } catch (err) {
    const e = err as Error & { httpStatus?: number };
    res.status(e.httpStatus || 500).json({ error: e.message || "Gagal memproses asisten AI." });
  }
});

// =============================================================================
// 1b) AI MANAGER DISCUSSION ENDPOINT (Flexible CFO/Manager + Loan/Product Review)
// =============================================================================
app.post("/api/assistant/manager", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 2500) : "";
    const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64.replace(/^data:[^;]+;base64,/, "") : "";
    const audioMimeType = typeof body.audioMimeType === "string" ? body.audioMimeType : "";
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.replace(/^data:[^;]+;base64,/, "") : "";
    const imageMimeType = typeof body.imageMimeType === "string" ? body.imageMimeType : "";
    if (!text && !imageBase64 && !audioBase64) {
      res.status(400).json({ error: "Tulis pertanyaan, rekam suara, atau lampirkan foto terlebih dahulu." });
      return;
    }
    if (audioBase64 && !ALLOWED_AUDIO_MIME.test(audioMimeType || "audio/webm")) {
      res.status(400).json({ error: "Format audio tidak didukung." });
      return;
    }
    if (imageBase64 && !ALLOWED_IMAGE_MIME.test(imageMimeType || "image/jpeg")) {
      res.status(400).json({ error: "Format gambar tidak didukung." });
      return;
    }
    const history = Array.isArray(body.history)
      ? body.history
          .slice(-10)
          .filter((m: unknown) => m && typeof m === "object")
          .map((m: { role?: string; text?: string }) => ({
            role: (m.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
            text: String(m.text || "").slice(0, 1200),
          }))
      : [];
    const snapshot = body.snapshot && typeof body.snapshot === "object" ? body.snapshot as Record<string, unknown> : {};
    const result = await runManagerDiscussion({
      text,
      audioBase64: audioBase64 || undefined,
      audioMimeType: audioBase64 ? cleanMime(audioMimeType, "audio/webm") : undefined,
      history,
      imageBase64: imageBase64 || undefined,
      imageMimeType: imageBase64 ? cleanMime(imageMimeType, "image/jpeg") : undefined,
      snapshot,
    });
    res.json(result);
  } catch (err) {
    const e = err as Error & { httpStatus?: number };
    res.status(e.httpStatus || 500).json({ error: e.message || "Gagal berdiskusi dengan Manajer AI." });
  }
});

// =============================================================================
// 2) INDONESIAN TTS ENDPOINT (Spoken Reply via gemini-3.8-flash-lite-tts)
// =============================================================================
app.post("/api/assistant/tts", async (req, res) => {
  try {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text.trim()) {
      res.status(400).json({ error: "Teks balasan suara kosong." });
      return;
    }
    const audio = await synthesizeIndonesianSpeech(text);
    res.json(audio);
  } catch (err) {
    const e = err as Error & { httpStatus?: number; quotaExhausted?: boolean; retryAfterSec?: number };
    res.status(e.httpStatus || 500).json({
      error: e.message || "Gagal membuat balasan suara.",
      quotaExhausted: Boolean(e.quotaExhausted),
      retryAfterSec: e.retryAfterSec,
    });
  }
});

// =============================================================================
// 3) TELEGRAM BOT BRIDGE (Token strictly server-side, locked to ownerChatId)
// =============================================================================
interface TelegramInboxItem {
  id: string;
  createdAt: string;
  sourceText: string;
  replyText: string;
  actions: unknown[];
  approved: boolean;
}

interface TelegramState {
  token: string;
  ownerChatId: string;
  botUsername: string;
  connected: boolean;
  lastUpdateId: number;
  lastPollAt: string | null;
  lastError: string;
  polling: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
  catalogSnapshot: AssistantRequestContext;
  pendingConfirmations: Map<string, { transcript: string; replyText: string; actions: unknown[] }>;
  approvedInbox: TelegramInboxItem[];
}

const tgState: TelegramState = {
  token: process.env.TELEGRAM_BOT_TOKEN || "",
  ownerChatId: process.env.TELEGRAM_OWNER_CHAT_ID || "",
  botUsername: "",
  connected: false,
  lastUpdateId: 0,
  lastPollAt: null,
  lastError: "",
  polling: false,
  pollTimer: null,
  catalogSnapshot: { storeName: "AW Store", mode: "bos", products: [], wallets: [], aliases: {} },
  pendingConfirmations: new Map(),
  approvedInbox: [],
};

async function tgApi(token: string, method: string, payload?: Record<string, unknown>) {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const resp = await fetch(url, {
    method: payload ? "POST" : "GET",
    headers: payload ? { "Content-Type": "application/json" } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = (await resp.json()) as { ok: boolean; result?: unknown; description?: string };
  if (!data.ok) {
    throw new Error(data.description || `Telegram API error (${method})`);
  }
  return data.result;
}

async function downloadTelegramFileBase64(token: string, fileId: string, fallbackMime: string) {
  const fileInfo = (await tgApi(token, "getFile", { file_id: fileId })) as { file_path?: string };
  if (!fileInfo?.file_path) throw new Error("File Telegram tidak ditemukan.");
  const fileResp = await fetch(`https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`);
  if (!fileResp.ok) throw new Error("Gagal mengunduh media dari Telegram.");
  const buf = Buffer.from(await fileResp.arrayBuffer());
  const contentType = fileResp.headers.get("content-type") || fallbackMime;
  return {
    base64: buf.toString("base64"),
    mimeType: cleanMime(contentType, fallbackMime),
  };
}

function stopTelegramPolling() {
  if (tgState.pollTimer) {
    clearInterval(tgState.pollTimer);
    tgState.pollTimer = null;
  }
}

async function pollTelegramOnce() {
  if (!tgState.connected || !tgState.token || !tgState.ownerChatId || tgState.polling) return;
  tgState.polling = true;
  try {
    const updates = (await tgApi(tgState.token, "getUpdates", {
      offset: tgState.lastUpdateId + 1,
      timeout: 0,
      allowed_updates: ["message", "callback_query"],
    })) as Array<Record<string, unknown>>;
    tgState.lastPollAt = new Date().toISOString();
    tgState.lastError = "";

    for (const upd of updates || []) {
      const updateId = Number(upd.update_id) || 0;
      if (updateId > tgState.lastUpdateId) tgState.lastUpdateId = updateId;

      // Handle inline confirmation button click
      const cb = upd.callback_query as
        | { id: string; data?: string; message?: { chat?: { id?: number | string }; message_id?: number } }
        | undefined;
      if (cb?.message?.chat?.id !== undefined) {
        const chatId = String(cb.message.chat.id);
        if (chatId !== tgState.ownerChatId) {
          await tgApi(tgState.token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Akses ditolak." }).catch(() => {});
          continue;
        }
        const rawData = String(cb.data || "");
        if (rawData.startsWith("ok:")) {
          const draftId = rawData.slice(3);
          const draft = tgState.pendingConfirmations.get(draftId);
          if (draft) {
            tgState.pendingConfirmations.delete(draftId);
            tgState.approvedInbox.push({
              id: draftId,
              createdAt: new Date().toISOString(),
              sourceText: draft.transcript,
              replyText: draft.replyText,
              actions: draft.actions,
              approved: true,
            });
            await tgApi(tgState.token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Masuk antrean kasir!" }).catch(() => {});
            await tgApi(tgState.token, "sendMessage", {
              chat_id: chatId,
              text: "Siap Bos! Sudah masuk antrean dan akan langsung disinkronkan ke kasir.",
            }).catch(() => {});
          } else {
            await tgApi(tgState.token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Draf sudah diproses." }).catch(() => {});
          }
        } else if (rawData.startsWith("cancel:")) {
          tgState.pendingConfirmations.delete(rawData.slice(7));
          await tgApi(tgState.token, "answerCallbackQuery", { callback_query_id: cb.id, text: "Dibatalkan." }).catch(() => {});
          await tgApi(tgState.token, "sendMessage", {
            chat_id: chatId,
            text: "Oke, perintah tadi dibatalkan.",
          }).catch(() => {});
        }
        continue;
      }

      // Handle text / voice / photo message
      const msg = upd.message as
        | {
            chat?: { id?: number | string };
            text?: string;
            caption?: string;
            voice?: { file_id: string; mime_type?: string };
            photo?: Array<{ file_id: string }>;
          }
        | undefined;
      if (!msg?.chat?.id) continue;
      const chatId = String(msg.chat.id);
      if (chatId !== tgState.ownerChatId) {
        continue;
      }

      const text = String(msg.text || msg.caption || "").trim();
      let audioBase64: string | undefined;
      let audioMimeType: string | undefined;
      let imageBase64: string | undefined;
      let imageMimeType: string | undefined;

      if (msg.voice?.file_id) {
        const dl = await downloadTelegramFileBase64(tgState.token, msg.voice.file_id, msg.voice.mime_type || "audio/ogg");
        audioBase64 = dl.base64;
        audioMimeType = dl.mimeType;
      } else if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        const biggest = msg.photo[msg.photo.length - 1];
        const dl = await downloadTelegramFileBase64(tgState.token, biggest.file_id, "image/jpeg");
        imageBase64 = dl.base64;
        imageMimeType = dl.mimeType;
      }

      if (!text && !audioBase64 && !imageBase64) continue;

      if (text === "/start") {
        await tgApi(tgState.token, "sendMessage", {
          chat_id: chatId,
          text: `Halo Bos! Asisten ${tgState.catalogSnapshot.storeName || "AW Store"} sudah terhubung. Kirim teks, voice note, atau foto nota belanja kapan saja.`,
        }).catch(() => {});
        continue;
      }

      const aiRes = await runAssistantCommand({
        text: text || undefined,
        audioBase64,
        audioMimeType,
        imageBase64,
        imageMimeType,
        context: { ...tgState.catalogSnapshot, mode: "bos" },
      });

      if (aiRes.actions.length > 0) {
        const draftId = `tg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        tgState.pendingConfirmations.set(draftId, {
          transcript: aiRes.transcript,
          replyText: aiRes.replyText,
          actions: aiRes.actions,
        });
        const actionList = aiRes.actions
          .map((a, idx: number) => {
            const summary = a && typeof a === "object" && "summary" in a ? String((a as { summary?: unknown }).summary || "Aksi") : "Aksi";
            return `${idx + 1}. ${summary}`;
          })
          .join("\n");
        const msgText = [
          `Pesan: "${aiRes.transcript}"`,
          "",
          aiRes.replyText,
          "",
          "Rencana aksi:",
          actionList,
          aiRes.clarifyQuestion ? `\nCatatan: ${aiRes.clarifyQuestion}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        await tgApi(tgState.token, "sendMessage", {
          chat_id: chatId,
          text: msgText,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "Ya, Simpan ke Kasir", callback_data: `ok:${draftId}` },
                { text: "Batal", callback_data: `cancel:${draftId}` },
              ],
            ],
          },
        }).catch(() => {});
      } else {
        await tgApi(tgState.token, "sendMessage", {
          chat_id: chatId,
          text: aiRes.clarifyQuestion ? `${aiRes.replyText}\n\n${aiRes.clarifyQuestion}` : aiRes.replyText,
        }).catch(() => {});
      }
    }
  } catch (err) {
    tgState.lastError = err instanceof Error ? err.message : "Gagal terhubung ke Telegram.";
  } finally {
    tgState.polling = false;
  }
}

function startTelegramPolling() {
  stopTelegramPolling();
  if (!tgState.connected || !tgState.token || !tgState.ownerChatId) return;
  tgState.pollTimer = setInterval(() => {
    pollTelegramOnce().catch(() => {});
  }, 5000);
}

app.get("/api/telegram/status", (_req, res) => {
  res.json({
    connected: tgState.connected,
    botUsername: tgState.botUsername,
    hasToken: Boolean(tgState.token),
    ownerChatIdMasked: maskSecretTail(tgState.ownerChatId, 4),
    lastPollAt: tgState.lastPollAt,
    lastError: tgState.lastError,
    pendingActionsCount: tgState.approvedInbox.length,
  });
});

app.post("/api/telegram/config", async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.action === "disconnect") {
      stopTelegramPolling();
      tgState.connected = false;
      tgState.token = "";
      tgState.ownerChatId = "";
      tgState.botUsername = "";
      tgState.lastError = "";
      tgState.pendingConfirmations.clear();
      res.json({ ok: true, connected: false });
      return;
    }

    const tokenInput = typeof body.botToken === "string" ? body.botToken.trim() : "";
    const ownerChatId = typeof body.ownerChatId === "string" ? body.ownerChatId.trim().replace(/[^0-9-]/g, "") : "";
    const token = tokenInput || tgState.token;

    if (!validateTelegramToken(token)) {
      res.status(400).json({ error: "Format Bot Token Telegram belum valid. Ambil dari @BotFather." });
      return;
    }
    if (!ownerChatId || !/^-?\d{5,20}$/.test(ownerChatId)) {
      res.status(400).json({ error: "Masukkan ID Telegram Bos berupa angka (bisa dicek di @userinfobot)." });
      return;
    }

    const me = (await tgApi(token, "getMe")) as { username?: string };
    tgState.token = token;
    tgState.ownerChatId = ownerChatId;
    tgState.botUsername = String(me?.username || "");
    tgState.connected = true;
    tgState.lastError = "";

    await tgApi(token, "sendMessage", {
      chat_id: ownerChatId,
      text: `Bot Telegram berhasil terhubung ke Kasir ${tgState.catalogSnapshot.storeName || "AW Store"}! Kirim teks, suara, atau foto nota kapan saja.`,
    }).catch(() => {});

    startTelegramPolling();
    res.json({
      ok: true,
      connected: true,
      botUsername: tgState.botUsername,
      ownerChatIdMasked: maskSecretTail(ownerChatId, 4),
    });
  } catch (err) {
    tgState.lastError = err instanceof Error ? err.message : "Gagal menghubungkan Telegram.";
    res.status(400).json({ error: tgState.lastError });
  }
});

app.post("/api/telegram/sync-catalog", (req, res) => {
  const ctx = req.body && typeof req.body === "object" ? req.body : {};
  tgState.catalogSnapshot = {
    storeName: typeof ctx.storeName === "string" ? ctx.storeName.slice(0, 80) : "AW Store",
    mode: "bos",
    products: Array.isArray(ctx.products) ? ctx.products.slice(0, 300) : [],
    wallets: Array.isArray(ctx.wallets) ? ctx.wallets.slice(0, 50) : [],
    aliases: ctx.aliases && typeof ctx.aliases === "object" ? ctx.aliases : {},
    staffNames: Array.isArray(ctx.staffNames) ? ctx.staffNames.slice(0, 30) : [],
    suppliers: Array.isArray(ctx.suppliers) ? ctx.suppliers.slice(0, 60) : [],
    todayStats: ctx.todayStats && typeof ctx.todayStats === "object" ? ctx.todayStats : undefined,
  };
  res.json({ ok: true });
});

app.post("/api/telegram/send-recap", async (req, res) => {
  if (!tgState.connected || !tgState.token || !tgState.ownerChatId) {
    res.status(400).json({ error: "Telegram belum terhubung di pengaturan." });
    return;
  }
  const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 3800) : "";
  if (!text) {
    res.status(400).json({ error: "Isi rekap kosong." });
    return;
  }
  try {
    await tgApi(tgState.token, "sendMessage", { chat_id: tgState.ownerChatId, text });
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Gagal kirim ke Telegram." });
  }
});

app.get("/api/telegram/inbox", (_req, res) => {
  res.json({ items: tgState.approvedInbox });
});

app.post("/api/telegram/ack", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids.map(String)) : new Set<string>();
  tgState.approvedInbox = tgState.approvedInbox.filter((it) => !ids.has(it.id));
  res.json({ ok: true, remaining: tgState.approvedInbox.length });
});

// Auto-connect Telegram if env vars are supplied
if (validateTelegramToken(tgState.token) && /^-?\d{5,20}$/.test(tgState.ownerChatId)) {
  tgApi(tgState.token, "getMe")
    .then((me) => {
      const info = me as { username?: string };
      tgState.botUsername = String(info?.username || "");
      tgState.connected = true;
      startTelegramPolling();
    })
    .catch((err) => {
      tgState.lastError = err instanceof Error ? err.message : "Auto-connect Telegram gagal.";
    });
}

// =============================================================================
// 4) FRONTEND SERVING (Vite middleware in dev, dist static in production)
// =============================================================================
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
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
    console.log(`AW Store server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
