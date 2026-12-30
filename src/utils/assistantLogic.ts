export interface AssistantProduct {
  id: string;
  name: string;
  price: number;
  hpp?: number;
  stock?: number;
  trackStock?: boolean;
  category?: string;
  barcodes?: string[];
  satuanList?: Array<{ id?: string; nama: string; isi: number; harga: number }>;
}

export interface AssistantWallet {
  id: string;
  name: string;
  cash: number;
  digital: number;
  total: number;
  includeInTotal?: boolean;
  linkedToStore?: boolean;
}

export type AssistantActionType =
  | "add_to_cart"
  | "record_pribadi"
  | "add_wallet_tx"
  | "adjust_wallet"
  | "purchase_stock"
  | "create_product"
  | "update_product_price"
  | "add_note"
  | "check_info"
  | "delete_tx"
  | "learn_alias"
  | "record_piutang"
  | "pay_piutang"
  | "adjust_stock";

export interface MatchResult<T> {
  best: T | null;
  candidates: T[];
  confidence: number;
  source: "alias" | "exact" | "fuzzy" | "none";
}

export function normalizeMatchText(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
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

function similarityScore(query: string, target: string): number {
  if (!query || !target) return 0;
  if (query === target) return 1;
  if (target.includes(query)) {
    return 0.85 + Math.min(0.14, (query.length / target.length) * 0.14);
  }
  if (query.includes(target)) {
    return 0.8 + Math.min(0.14, (target.length / query.length) * 0.14);
  }
  const qTokens = query.split(" ").filter(Boolean);
  const tTokens = target.split(" ").filter(Boolean);
  let matchedWeight = 0;
  for (const qt of qTokens) {
    let bestTok = 0;
    for (const tt of tTokens) {
      if (tt === qt) {
        bestTok = 1;
        break;
      }
      if (tt.includes(qt) || qt.includes(tt)) {
        bestTok = Math.max(bestTok, 0.9);
      } else if (qt.length >= 4 && tt.length >= 4) {
        const dist = levenshtein(qt, tt);
        if (dist <= 1) bestTok = Math.max(bestTok, 0.84);
        else if (dist === 2 && Math.max(qt.length, tt.length) >= 6) bestTok = Math.max(bestTok, 0.7);
      }
    }
    matchedWeight += bestTok;
  }
  const queryCoverage = qTokens.length > 0 ? matchedWeight / qTokens.length : 0;
  const maxLen = Math.max(query.length, target.length);
  const editScore = Math.max(0, 1 - levenshtein(query, target) / maxLen);
  // Slight preference for tighter product name matches when query coverage ties
  const lengthBonus = Math.min(0.08, (Math.min(qTokens.length, tTokens.length) / Math.max(1, tTokens.length)) * 0.08);
  return Math.max(queryCoverage * 0.88 + (queryCoverage >= 0.7 ? lengthBonus : 0), editScore * 0.88);
}

export function matchProductWithAliases(
  spoken: string,
  products: AssistantProduct[],
  aliasMap: Record<string, string> = {},
): MatchResult<AssistantProduct> {
  const q = normalizeMatchText(spoken);
  if (!q || !Array.isArray(products) || products.length === 0) {
    return { best: null, candidates: [], confidence: 0, source: "none" };
  }

  // 1. Learned store alias map (exact normalized phrase)
  const aliasedId = aliasMap[q];
  if (aliasedId) {
    const found = products.find((p) => p.id === aliasedId);
    if (found) {
      return { best: found, candidates: [found], confidence: 1, source: "alias" };
    }
  }

  // 2. Exact normalized product name or barcode
  const exact = products.find(
    (p) =>
      normalizeMatchText(p.name) === q ||
      (Array.isArray(p.barcodes) && p.barcodes.some((bc) => normalizeMatchText(bc) === q)),
  );
  if (exact) {
    return { best: exact, candidates: [exact], confidence: 1, source: "exact" };
  }

  // 3. Score against product names (and partial alias keys)
  const scored = products
    .map((p) => ({
      product: p,
      score: similarityScore(q, normalizeMatchText(p.name)),
    }))
    .filter((x) => x.score >= 0.42)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { best: null, candidates: [], confidence: 0, source: "none" };
  }

  return {
    best: scored[0].score >= 0.52 ? scored[0].product : null,
    candidates: scored.slice(0, 4).map((x) => x.product),
    confidence: Number(scored[0].score.toFixed(3)),
    source: "fuzzy",
  };
}

export function matchWalletByName(
  spoken: string,
  wallets: AssistantWallet[],
  defaultWalletId = "kas-aw-store",
): MatchResult<AssistantWallet> {
  const list = Array.isArray(wallets) ? wallets : [];
  if (list.length === 0) {
    return { best: null, candidates: [], confidence: 0, source: "none" };
  }
  const q = normalizeMatchText(spoken);
  if (!q) {
    const def = list.find((w) => w.id === defaultWalletId || w.linkedToStore) || list[0];
    return { best: def, candidates: [def], confidence: 0.7, source: "exact" };
  }
  const exact = list.find((w) => normalizeMatchText(w.name) === q || w.id === spoken);
  if (exact) {
    return { best: exact, candidates: [exact], confidence: 1, source: "exact" };
  }
  const scored = list
    .map((w) => ({ wallet: w, score: similarityScore(q, normalizeMatchText(w.name)) }))
    .filter((x) => x.score >= 0.45)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) {
    return { best: null, candidates: [], confidence: 0, source: "none" };
  }
  return {
    best: scored[0].score >= 0.55 ? scored[0].wallet : null,
    candidates: scored.slice(0, 3).map((x) => x.wallet),
    confidence: Number(scored[0].score.toFixed(3)),
    source: "fuzzy",
  };
}

export function isBossProtectedAction(
  actionType: AssistantActionType,
  meta?: { walletId?: string; defaultWalletId?: string; infoTopic?: string },
): boolean {
  const defId = meta?.defaultWalletId || "kas-aw-store";
  if (
    actionType === "delete_tx" ||
    actionType === "adjust_wallet" ||
    actionType === "purchase_stock" ||
    actionType === "create_product" ||
    actionType === "update_product_price" ||
    actionType === "adjust_stock"
  ) {
    return true;
  }
  if (actionType === "add_wallet_tx") {
    if (!meta?.walletId) return false;
    return meta.walletId !== defId;
  }
  if (actionType === "check_info") {
    const topic = meta?.infoTopic || "";
    return (
      topic === "profit" ||
      topic === "hpp" ||
      topic === "wallets" ||
      topic === "daily_recap" ||
      topic === "purchases" ||
      topic === "expenses" ||
      topic === "utang"
    );
  }
  return false;
}

export function evaluatePriceJump(
  oldHpp: number,
  newHpp: number,
  thresholdPct = 0.05,
): { jumped: boolean; delta: number; pct: number } {
  const prev = Number(oldHpp) || 0;
  const next = Number(newHpp) || 0;
  if (prev <= 0 || next <= prev) {
    return { jumped: false, delta: Math.round(next - prev), pct: 0 };
  }
  const delta = Math.round(next - prev);
  const pct = delta / prev;
  return {
    jumped: pct >= thresholdPct,
    delta,
    pct: Number((pct * 100).toFixed(1)),
  };
}

export function validateTelegramToken(token: string): boolean {
  return /^\d{5,15}:[A-Za-z0-9_-]{25,80}$/.test(String(token || "").trim());
}

export function maskSecretTail(val: string, visible = 4): string {
  const s = String(val || "").trim();
  if (!s) return "";
  if (s.length <= visible) return "****";
  return `${"*".repeat(Math.min(8, Math.max(3, s.length - visible)))}${s.slice(-visible)}`;
}

export interface DailyRecapInput {
  storeName: string;
  dateLabel: string;
  salesCount: number;
  omzet: number;
  tunai: number;
  nonTunai: number;
  pengeluaran: number;
  topItems: Array<{ name: string; qty: number }>;
  lowStockItems: Array<{ name: string; stock: number }>;
  pribadiItems: Array<{ penerima: string; summary: string }>;
}

function fmtRp(n: number): string {
  const val = Math.round(Number(n) || 0);
  const sign = val < 0 ? "-" : "";
  return `${sign}Rp ${Math.abs(val).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

export function formatDailyRecapText(input: DailyRecapInput): string {
  const lines: string[] = [
    `Rekap ${input.storeName} — ${input.dateLabel}`,
    `• Transaksi: ${input.salesCount}x`,
    `• Omzet: ${fmtRp(input.omzet)}`,
    `• Tunai: ${fmtRp(input.tunai)} | Non-Tunai/QRIS: ${fmtRp(input.nonTunai)}`,
    `• Pengeluaran: ${fmtRp(input.pengeluaran)}`,
  ];
  if (input.topItems.length > 0) {
    lines.push(
      `• Terlaris: ${input.topItems
        .slice(0, 3)
        .map((x) => `${x.name} (${x.qty})`)
        .join(", ")}`,
    );
  }
  if (input.lowStockItems.length > 0) {
    lines.push(
      `• Stok menipis: ${input.lowStockItems
        .slice(0, 5)
        .map((x) => `${x.name} (sisa ${x.stock})`)
        .join(", ")}`,
    );
  }
  if (input.pribadiItems.length > 0) {
    lines.push(
      `• Ambil pribadi: ${input.pribadiItems
        .slice(0, 5)
        .map((x) => `${x.penerima} (${x.summary})`)
        .join("; ")}`,
    );
  }
  return lines.join("\n");
}

export type RouterProviderType = "server" | "openai" | "gemini";

export interface RouterProviderConfig {
  id: string;
  name: string;
  type: RouterProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  enabled: boolean;
}

export function shouldFailoverStatus(status: number): boolean {
  if (status === 401 || status === 403 || status === 404 || status === 408 || status === 429) {
    return true;
  }
  return status >= 500 && status <= 599;
}

export function computeCooldownMs(status: number): number {
  if (status === 429) return 60_000;
  if (status === 404) return 10 * 60_000;
  if (status === 401 || status === 403) return 5 * 60_000;
  return 20_000;
}

export function isProviderInCooldown(cooldownUntil: number | undefined, now = Date.now()): boolean {
  return typeof cooldownUntil === "number" && cooldownUntil > now;
}

export function orderRouterProviders(
  providers: RouterProviderConfig[],
  cooldownMap: Record<string, number> = {},
  now = Date.now(),
): RouterProviderConfig[] {
  const enabled = (Array.isArray(providers) ? providers : []).filter((p) => p && p.enabled);
  const ready = enabled.filter((p) => !isProviderInCooldown(cooldownMap[p.id], now));
  const cooling = enabled
    .filter((p) => isProviderInCooldown(cooldownMap[p.id], now))
    .sort((a, b) => (cooldownMap[a.id] || 0) - (cooldownMap[b.id] || 0));
  return [...ready, ...cooling];
}

export function extractJsonObject(raw: string): Record<string, unknown> {
  const s = String(raw || "").trim();
  if (!s) return {};
  try {
    const direct = JSON.parse(s);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Try extracting fenced block or first balanced object
  }
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    try {
      const parsed = JSON.parse(fenced[1].trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(s.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export interface BatchHppItem {
  name: string;
  totalPcs: number;
  lineSubtotal: number;
}

export interface AllocatedBatchHppRow extends BatchHppItem {
  allocatedTotal: number;
  extraFeeShare: number;
  hppPerPcs: number;
}

export interface BatchHppResult {
  rawSubtotal: number;
  effectiveTotal: number;
  extraFee: number;
  rows: AllocatedBatchHppRow[];
}

export function allocateBatchHpp(
  items: BatchHppItem[],
  grandTotalOverride = 0,
): BatchHppResult {
  const clean = (Array.isArray(items) ? items : []).map((it) => ({
    name: String(it.name || "").trim(),
    totalPcs: Math.max(1, Math.round(Number(it.totalPcs) || 1)),
    lineSubtotal: Math.max(0, Math.round(Number(it.lineSubtotal) || 0)),
  }));
  if (!clean.length) {
    return { rawSubtotal: 0, effectiveTotal: 0, extraFee: 0, rows: [] };
  }
  const rawSubtotal = clean.reduce((s, r) => s + r.lineSubtotal, 0);
  const override = Math.round(Number(grandTotalOverride) || 0);
  const effectiveTotal = override > 0 ? override : rawSubtotal;
  const extraFee = effectiveTotal - rawSubtotal;

  if (extraFee === 0) {
    return {
      rawSubtotal,
      effectiveTotal,
      extraFee: 0,
      rows: clean.map((r) => ({
        ...r,
        allocatedTotal: r.lineSubtotal,
        extraFeeShare: 0,
        hppPerPcs: Math.round(r.lineSubtotal / r.totalPcs),
      })),
    };
  }

  // Allocate extra fee proportionally by lineSubtotal (or equally if all subtotals are 0)
  let distributed = 0;
  let largestIdx = 0;
  let largestVal = -1;
  const rows: AllocatedBatchHppRow[] = clean.map((r, idx) => {
    const weight = rawSubtotal > 0 ? r.lineSubtotal / rawSubtotal : 1 / clean.length;
    const share = Math.round(extraFee * weight);
    distributed += share;
    const refVal = rawSubtotal > 0 ? r.lineSubtotal : r.totalPcs;
    if (refVal > largestVal) {
      largestVal = refVal;
      largestIdx = idx;
    }
    const allocatedTotal = Math.max(0, r.lineSubtotal + share);
    return {
      ...r,
      extraFeeShare: share,
      allocatedTotal,
      hppPerPcs: Math.round(allocatedTotal / r.totalPcs),
    };
  });

  // Put rounding remainder on the largest line so total matches exactly to the Rupiah
  const remainder = extraFee - distributed;
  if (remainder !== 0 && rows[largestIdx]) {
    rows[largestIdx].extraFeeShare += remainder;
    rows[largestIdx].allocatedTotal = Math.max(0, rows[largestIdx].lineSubtotal + rows[largestIdx].extraFeeShare);
    rows[largestIdx].hppPerPcs = Math.round(rows[largestIdx].allocatedTotal / rows[largestIdx].totalPcs);
  }

  return { rawSubtotal, effectiveTotal, extraFee, rows };
}

export type AssistantDatePreset = "today" | "yesterday" | "week" | "month" | "custom";

export interface ResolvedDateRange {
  preset: AssistantDatePreset;
  startStr: string;
  endStr: string;
  label: string;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function isValidIsoDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
}

export function resolveAssistantDateRange(
  input: { dateRange?: string; dateStart?: string; dateEnd?: string } = {},
  todayIso: string,
): ResolvedDateRange {
  const base = isValidIsoDate(todayIso) ? todayIso.trim() : new Date().toISOString().slice(0, 10);
  const rawPreset = String(input.dateRange || "").toLowerCase().trim();
  const rawStart = isValidIsoDate(input.dateStart) ? input.dateStart.trim() : "";
  const rawEnd = isValidIsoDate(input.dateEnd) ? input.dateEnd.trim() : "";

  if (rawStart) {
    const end = rawEnd && rawEnd >= rawStart ? rawEnd : rawStart;
    return {
      preset: "custom",
      startStr: rawStart,
      endStr: end,
      label: rawStart === end ? rawStart : `${rawStart} s/d ${end}`,
    };
  }
  if (rawPreset === "yesterday" || rawPreset === "kemarin") {
    const y = addDaysIso(base, -1);
    return { preset: "yesterday", startStr: y, endStr: y, label: "Kemarin" };
  }
  if (rawPreset === "week" || rawPreset === "minggu" || rawPreset === "minggu_ini" || rawPreset === "7d") {
    return { preset: "week", startStr: addDaysIso(base, -6), endStr: base, label: "7 Hari Terakhir" };
  }
  if (rawPreset === "month" || rawPreset === "bulan" || rawPreset === "bulan_ini" || rawPreset === "30d") {
    return { preset: "month", startStr: `${base.slice(0, 7)}-01`, endStr: base, label: "Bulan Ini" };
  }
  return { preset: "today", startStr: base, endStr: base, label: "Hari Ini" };
}

export interface PurchaseRecordInput {
  id?: string;
  waktu?: string;
  _date?: string;
  produkNama?: string;
  supplierNama?: string;
  qty?: number;
  hpp?: number;
  totalBiaya?: number;
}

export interface KasBelanjaInput {
  id?: string;
  time?: string;
  _date?: string;
  type?: string;
  kategori?: string;
  keterangan?: string;
  supplier?: string;
  jumlah?: number;
}

export interface GroupedSupplierPurchase {
  supplierKey: string;
  supplierName: string;
  totalAmount: number;
  totalPcs: number;
  items: Array<{
    name: string;
    qty: number;
    hpp: number;
    total: number;
    date: string;
    isKasOnly?: boolean;
  }>;
}

export interface PurchaseSummaryResult {
  totalAmount: number;
  totalPcs: number;
  totalItems: number;
  supplierCount: number;
  groups: GroupedSupplierPurchase[];
}

export function groupPurchasesBySupplier(
  hppRecords: PurchaseRecordInput[],
  kasEntries: KasBelanjaInput[] = [],
  supplierFilter = "",
): PurchaseSummaryResult {
  const filterNorm = normalizeMatchText(supplierFilter);
  const bySupplier = new Map<string, GroupedSupplierPurchase>();
  const hppTotalByDate = new Map<string, number>();

  const ensureGroup = (rawName: string): GroupedSupplierPurchase => {
    const label = String(rawName || "").trim() || "Toko tidak tercatat";
    const key = normalizeMatchText(label) || "__unknown__";
    let grp = bySupplier.get(key);
    if (!grp) {
      grp = { supplierKey: key, supplierName: label, totalAmount: 0, totalPcs: 0, items: [] };
      bySupplier.set(key, grp);
    }
    return grp;
  };

  for (const r of Array.isArray(hppRecords) ? hppRecords : []) {
    if (!r) continue;
    const qty = Math.max(0, Math.round(Number(r.qty) || 0));
    const total = Math.max(0, Math.round(Number(r.totalBiaya) || (Number(r.hpp) || 0) * qty));
    const hpp = Math.max(0, Math.round(Number(r.hpp) || (qty > 0 ? total / qty : 0)));
    const supName = String(r.supplierNama || "").trim() || "Toko tidak tercatat";
    const dateKey = String(r._date || (r.waktu ? String(r.waktu).slice(0, 10) : "")).trim();
    if (dateKey) {
      hppTotalByDate.set(dateKey, (hppTotalByDate.get(dateKey) || 0) + total);
    }
    if (filterNorm && !normalizeMatchText(supName).includes(filterNorm) && !normalizeMatchText(r.produkNama || "").includes(filterNorm)) {
      continue;
    }
    const grp = ensureGroup(supName);
    grp.totalAmount += total;
    grp.totalPcs += qty;
    grp.items.push({
      name: String(r.produkNama || "Barang").trim(),
      qty,
      hpp,
      total,
      date: dateKey,
    });
  }

  // Include manual kas "Belanja Produk (Stok)" entries ONLY if not already covered by riwayat-hpp on that date
  for (const k of Array.isArray(kasEntries) ? kasEntries : []) {
    if (!k || k.type !== "keluar") continue;
    const kat = String(k.kategori || "").toLowerCase();
    const isStockBuy = kat.includes("belanja") && (kat.includes("produk") || kat.includes("stok") || kat.includes("kulakan"));
    if (!isStockBuy) continue;
    const amount = Math.max(0, Math.round(Number(k.jumlah) || 0));
    if (amount <= 0) continue;
    const dateKey = String(k._date || (k.time ? String(k.time).slice(0, 10) : "")).trim();
    const hppSumForDay = dateKey ? (hppTotalByDate.get(dateKey) || 0) : 0;
    // Skip kas entry if it matches an already-counted riwayat-hpp batch (exact or within 50 Rp rounding)
    if (hppSumForDay > 0 && Math.abs(hppSumForDay - amount) <= 50) continue;
    const supName = String(k.supplier || "").trim() || "Toko tidak tercatat";
    if (filterNorm && !normalizeMatchText(supName).includes(filterNorm) && !normalizeMatchText(k.keterangan || "").includes(filterNorm)) {
      continue;
    }
    // Check if an existing group with the same supplier already has this exact amount
    const supKey = normalizeMatchText(supName) || "__unknown__";
    const existingGrp = bySupplier.get(supKey);
    if (existingGrp && Math.abs(existingGrp.totalAmount - amount) <= 50) continue;
    const grp = ensureGroup(supName);
    grp.totalAmount += amount;
    grp.items.push({
      name: String(k.keterangan || "Belanja stok (catatan kas)").trim(),
      qty: 1,
      hpp: amount,
      total: amount,
      date: dateKey,
      isKasOnly: true,
    });
  }

  const groups = Array.from(bySupplier.values()).sort((a, b) => b.totalAmount - a.totalAmount);
  return {
    totalAmount: groups.reduce((s, g) => s + g.totalAmount, 0),
    totalPcs: groups.reduce((s, g) => s + g.totalPcs, 0),
    totalItems: groups.reduce((s, g) => s + g.items.length, 0),
    supplierCount: groups.length,
    groups,
  };
}

const RECEIPT_STOP_WORDS = new Set([
  "pcs", "pc", "box", "pack", "pak", "isi", "set", "lusin", "lsn", "dz", "dozen",
  "kodi", "roll", "rol", "biji", "bh", "buah", "bks", "bungkus", "sch", "sachet",
  "ori", "original", "murah", "promo", "grosir", "cod", "terbaru", "termurah",
  "berkualitas", "premium", "import", "impor", "lokal", "super", "best", "seller",
  "dan", "atau", "untuk", "dengan", "di", "ke", "dari", "yang", "warna", "motif", "random",
]);

const RECEIPT_SYNONYMS: Record<string, string> = {
  bolpoin: "pulpen",
  bolpen: "pulpen",
  ballpoint: "pulpen",
  ballpen: "pulpen",
  pena: "pulpen",
  pen: "pulpen",
  pens: "pulpen",
  spdl: "spidol",
  std: "standard",
  stndrd: "standard",
  htm: "hitam",
  ht: "hitam",
  blk: "hitam",
  black: "hitam",
  mrh: "merah",
  mr: "merah",
  red: "merah",
  br: "biru",
  blue: "biru",
  hju: "hijau",
  hij: "hijau",
  kng: "kuning",
  pth: "putih",
  wht: "putih",
  lkbn: "lakban",
  lkb: "lakban",
  tissue: "tisu",
  tissu: "tisu",
  plstk: "plastik",
  plst: "plastik",
  btr: "baterai",
  batre: "baterai",
  batrai: "baterai",
  battery: "baterai",
  krt: "kertas",
  bku: "buku",
  kcl: "kecil",
  sm: "kecil",
  small: "kecil",
  bsr: "besar",
  lg: "besar",
  large: "besar",
  pjg: "panjang",
  pdk: "pendek",
  mny: "minyak",
  myk: "minyak",
  grm: "gram",
  gr: "gram",
  lbr: "lembar",
  lembr: "lembar",
  lmp: "lampu",
  kbl: "kabel",
  chr: "charger",
  cgr: "charger",
  cas: "charger",
  krtu: "kartu",
  gntng: "gantungan",
  gntg: "gantungan",
  knc: "kunci",
  pnsl: "pensil",
  psl: "pensil",
  phps: "penghapus",
  pgps: "penghapus",
  pnggrs: "penggaris",
  pgrs: "penggaris",
  korek: "korek",
  krk: "korek",
  mkn: "makan",
  mnm: "minum",
};

function canonicalReceiptTokens(raw: string): string[] {
  const n = normalizeMatchText(raw);
  if (!n) return [];
  const rawTokens = n.split(" ").filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    if (RECEIPT_STOP_WORDS.has(tok)) continue;
    const mapped = RECEIPT_SYNONYMS[tok] || tok;
    if (mapped.length < 2 && !/^\d+$/.test(mapped)) continue;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

export interface ProductSuggestion {
  id: string;
  name: string;
  price: number;
  stock?: number;
  score: number;
}

export function suggestSimilarProducts(
  receiptName: string,
  products: AssistantProduct[],
  aliasMap: Record<string, string> = {},
  limit = 3,
): ProductSuggestion[] {
  const list = Array.isArray(products) ? products : [];
  const qNorm = normalizeMatchText(receiptName);
  if (!qNorm || list.length === 0 || limit <= 0) return [];

  const qTokens = canonicalReceiptTokens(receiptName);
  if (!qTokens.length) return [];

  // Map product id -> existing alias tokens for extra recall
  const aliasTokensById = new Map<string, string[]>();
  for (const [phrase, pid] of Object.entries(aliasMap || {})) {
    const toks = canonicalReceiptTokens(phrase);
    if (!toks.length) continue;
    const prev = aliasTokensById.get(pid) || [];
    aliasTokensById.set(pid, prev.concat(toks));
  }

  const scored: ProductSuggestion[] = [];
  for (const p of list) {
    if (!p || !p.id || !p.name) continue;
    const pNorm = normalizeMatchText(p.name);
    if (!pNorm) continue;

    // Exact or alias hit gets highest score
    if (aliasMap[qNorm] === p.id || pNorm === qNorm) {
      scored.push({ id: p.id, name: p.name, price: p.price || 0, stock: p.stock, score: 1 });
      continue;
    }

    const pTokens = canonicalReceiptTokens(p.name);
    const extraAliasTokens = aliasTokensById.get(p.id) || [];
    const targetTokens = extraAliasTokens.length ? Array.from(new Set(pTokens.concat(extraAliasTokens))) : pTokens;
    if (!targetTokens.length) continue;

    let qHits = 0;
    for (const qt of qTokens) {
      let best = 0;
      for (const tt of targetTokens) {
        if (tt === qt) {
          best = 1;
          break;
        }
        if (qt.length >= 3 && tt.length >= 3 && (tt.startsWith(qt) || qt.startsWith(tt))) {
          best = Math.max(best, 0.85);
        } else if (qt.length >= 4 && tt.length >= 4 && levenshtein(qt, tt) <= 1) {
          best = Math.max(best, 0.8);
        }
      }
      qHits += best;
    }

    let pHits = 0;
    for (const pt of pTokens) {
      for (const qt of qTokens) {
        if (pt === qt) {
          pHits += 1;
          break;
        }
        if (qt.length >= 3 && pt.length >= 3 && (pt.startsWith(qt) || qt.startsWith(pt))) {
          pHits += 0.85;
          break;
        }
        if (qt.length >= 4 && pt.length >= 4 && levenshtein(qt, pt) <= 1) {
          pHits += 0.8;
          break;
        }
      }
    }

    const qCov = qHits / qTokens.length;
    const pCov = pTokens.length > 0 ? pHits / pTokens.length : 0;
    const baseScore = Math.max(qCov * 0.55 + pCov * 0.45, pCov >= 0.99 ? 0.82 : 0);
    const containsBonus = pNorm.includes(qNorm) || qNorm.includes(pNorm) ? 0.12 : 0;
    const finalScore = Math.min(0.99, Number((baseScore + containsBonus).toFixed(3)));

    if (finalScore >= 0.25 && (qHits >= 0.8 || pHits >= 0.8 || containsBonus > 0)) {
      scored.push({
        id: p.id,
        name: p.name,
        price: p.price || 0,
        stock: p.stock,
        score: finalScore,
      });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}

// =============================================================================
// REAL-WORLD SPOKEN ITEM RESOLUTION & SAFETY GUARDRAILS
// Handles:
// - Generic words vs store brand names ("permen karet" -> "Big Babol")
// - Hallucinated AI productId ("teh pucuk" wrongly tagged as "Teh Gelas")
// - Ambiguous variants/flavors ("es krim" with multiple prices)
// - Spoken price vs catalog price mismatch ("teh 4rb" vs Rp 1.000)
// - Suspicious STT qty confusion ("ambil 1000 es krim" -> likely Rp 1.000)
// =============================================================================

export const WARUNG_GENERIC_GROUPS: Array<{ triggers: string[]; keywords: string[]; categories?: string[] }> = [
  {
    triggers: ["permen karet", "bubble gum", "chewing gum", "permen"],
    keywords: ["big babol", "bigbabol", "yosan", "relaxa", "kopiko", "mintz", "kis", "chupa", "fox", "alpenliebe", "mentos", "permen", "gum", "marbel", "milkita", "hexos", "blaster", "tamarind"],
    categories: ["permen", "candy", "manisan", "snack", "jajanan"],
  },
  {
    triggers: ["air mineral", "air putih", "air botol", "aqua"],
    keywords: ["aqua", "le minerale", "minerale", "vit", "ades", "cleo", "club", "crystalin", "pristine", "amidis", "air"],
    categories: ["minuman", "air"],
  },
  {
    triggers: ["mie instan", "mi instan", "mie", "mi"],
    keywords: ["indomie", "sedap", "sedaap", "sarimi", "supermi", "pop mie", "popmie", "mie", "sukses", "gaga", "lemonilo", "intermie"],
    categories: ["mie", "makanan", "sembako"],
  },
  {
    triggers: ["es krim", "eskrim", "ice cream", "es"],
    keywords: ["aice", "walls", "wall", "cornetto", "magnum", "feast", "paddle", "campina", "glico", "joyday", "es krim", "eskrim", "kiko", "pino", "mochi", "stik"],
    categories: ["es", "es krim", "ice cream", "frozen"],
  },
  {
    triggers: ["teh", "minuman teh", "teh botol", "es teh"],
    keywords: ["teh pucuk", "pucuk", "teh botol", "sosro", "teh gelas", "frestea", "ichi ocha", "fruit tea", "nu green", "golda", "teh kotak", "sariwangi", "tong tji", "teh", "javana"],
    categories: ["minuman", "teh"],
  },
  {
    triggers: ["kopi", "kopi saset", "kopi sachet", "kopi hitam", "kopi susu"],
    keywords: ["kapal api", "good day", "goodday", "abc", "torabika", "luwak", "nescafe", "kopiko", "indocafe", "top coffee", "pikopi", "kopi", "golda", "fresco"],
    categories: ["minuman", "kopi"],
  },
  {
    triggers: ["odol", "pasta gigi"],
    keywords: ["pepsodent", "ciptadent", "sensodyne", "colgate", "formula", "close up", "closeup", "kodomo", "pasta gigi", "odol"],
    categories: ["sabun", "perawatan", "mandi", "toiletries"],
  },
  {
    triggers: ["sampo", "shampoo", "shampo"],
    keywords: ["pantene", "sunsilk", "clear", "head", "lifebuoy", "rejoice", "dove", "zinc", "emeron", "tresemme", "sampo", "shampo", "shampoo"],
    categories: ["sabun", "perawatan", "mandi", "toiletries"],
  },
  {
    triggers: ["sabun cuci piring", "cuci piring"],
    keywords: ["sunlight", "mama lemon", "mamalemon", "ekonomi", "sparkling", "sabun piring", "cuci piring"],
    categories: ["sabun", "kebersihan", "rumah tangga"],
  },
  {
    triggers: ["deterjen", "sabun cuci", "sabun baju"],
    keywords: ["rinso", "attack", "daia", "soklin", "so klin", "surf", "jaz", "gentle gen", "molto", "downy", "deterjen", "sabun cuci"],
    categories: ["sabun", "kebersihan", "laundry"],
  },
  {
    triggers: ["obat nyamuk", "anti nyamuk"],
    keywords: ["baygon", "hit", "autan", "soffell", "vape", "tiga roda", "kingkong", "force magic", "obat nyamuk"],
    categories: ["kebersihan", "rumah tangga", "obat"],
  },
  {
    triggers: ["tisu", "tissue"],
    keywords: ["paseo", "nice", "jolly", "tessa", "multi", "montis", "livi", "tisu", "tissue"],
    categories: ["tisu", "rumah tangga", "atk"],
  },
  {
    triggers: ["chiki", "ciki", "snack", "cemilan", "makanan ringan"],
    keywords: ["taro", "chitato", "lays", "cheetos", "piattos", "qtela", "kusuka", "jetz", "chiki", "ciki", "french fries", "ring", "momogi", "nabati", "twisko", "potabee", "maxicorn", "krisbee"],
    categories: ["snack", "jajanan", "makanan ringan", "cemilan"],
  },
  {
    triggers: ["biskuit", "roti", "kue"],
    keywords: ["roma", "oreo", "better", "slai", "malkist", "regal", "khong guan", "nissin", "hatari", "sari roti", "aoka", "beng beng", "nextar", "good time", "biskuit", "roti", "wafer"],
    categories: ["roti", "biskuit", "snack", "kue"],
  },
  {
    triggers: ["rokok", "kretek"],
    keywords: ["sampoerna", "surya", "gudang garam", "djarum", "marlboro", "la ", "evo", "camel", "esse", "magnum", "dunhill", "juara", "gajah baru", "rokok", "bentoel", "diplomat", "samsu", "dji sam soe"],
    categories: ["rokok", "tembakau"],
  },
  {
    triggers: ["pulpen", "bolpen", "bolpoin", "pena"],
    keywords: ["standard", "joyko", "kenko", "faster", "snowman", "pilot", "faber", "ae7", "pulpen", "bolpen", "pena", "gel pen", "zebra"],
    categories: ["atk", "alat tulis", "pulpen"],
  },
  {
    triggers: ["korek", "mancis", "korek api"],
    keywords: ["tokai", "cricket", "m2000", "alfamart", "korek", "mancis"],
    categories: ["rokok", "rumah tangga", "lainnya"],
  },
  {
    triggers: ["susu", "susu kotak", "susu uht"],
    keywords: ["ultra", "indomilk", "frisian", "bendera", "dancow", "bear brand", "milo", "ovaltine", "real good", "milku", "cimory", "zee", "hilo", "susu"],
    categories: ["minuman", "susu"],
  },
];

export type StrictMatchStatus = "matched" | "ambiguous" | "not_found" | "price_mismatch";

export interface StrictMatchCandidate {
  product: AssistantProduct;
  score: number;
  reason: string;
}

export interface StrictProductMatchResult {
  status: StrictMatchStatus;
  best: AssistantProduct | null;
  candidates: StrictMatchCandidate[];
  confidence: number;
  source: "alias" | "exact" | "barcode" | "verified_id" | "fuzzy" | "generic" | "none";
  priceMismatch: boolean;
  priceDiff: number;
  rejectedAiId: boolean;
  reason: string;
}

export interface ResolveSpokenProductInput {
  spokenName: string;
  productId?: string;
  productName?: string;
  spokenPrice?: number;
  products: AssistantProduct[];
  aliasMap?: Record<string, string>;
}

const SHORT_GENERIC_TERMS = new Set([
  "teh", "kopi", "mie", "mi", "es", "es krim", "eskrim", "susu", "air", "roti",
  "permen", "sabun", "sampo", "shampo", "rokok", "snack", "chiki", "ciki",
  "pulpen", "pena", "pensil", "buku", "tisu", "minyak", "gula", "biskuit",
  "wafer", "kue", "obat", "baterai", "korek", "plastik", "lakban", "spidol",
]);

function matchesGenericGroup(q: string, p: AssistantProduct): { matched: boolean; label: string } {
  const pNorm = normalizeMatchText(p.name);
  const pCat = normalizeMatchText(p.category || "");
  for (const grp of WARUNG_GENERIC_GROUPS) {
    const triggered = grp.triggers.some((tr) => q === tr || (tr.includes(" ") && q.includes(tr)));
    if (!triggered) continue;
    const kwHit = grp.keywords.some((kw) => pNorm.includes(kw));
    const catHit = (grp.categories || []).some((cat) => pCat && pCat.includes(cat));
    if (kwHit || catHit) {
      return { matched: true, label: grp.triggers[0] };
    }
  }
  return { matched: false, label: "" };
}

function priceSimilarityBonus(spokenPrice: number, prodPrice: number): number {
  const sp = Number(spokenPrice) || 0;
  const pp = Number(prodPrice) || 0;
  if (sp <= 0 || pp <= 0) return 0;
  const diff = Math.abs(sp - pp);
  const pct = diff / Math.max(sp, pp);
  if (diff <= 200 || pct <= 0.05) return 0.18;
  if (pct <= 0.15) return 0.08;
  return -0.06;
}

export function checkPriceMismatch(spokenPrice: number, catalogPrice: number): { mismatch: boolean; diff: number } {
  const sp = Math.round(Number(spokenPrice) || 0);
  const cp = Math.round(Number(catalogPrice) || 0);
  if (sp <= 0 || cp <= 0) return { mismatch: false, diff: 0 };
  const diff = sp - cp;
  const absDiff = Math.abs(diff);
  const pct = absDiff / Math.max(sp, cp);
  return {
    mismatch: absDiff > 500 && pct >= 0.15,
    diff,
  };
}

export function checkQtySanity(qty: number, isPersonalOrCart = true): { suspicious: boolean; warning: string } {
  const n = Math.round(Number(qty) || 0);
  if (!Number.isFinite(n) || n <= 0) {
    return { suspicious: true, warning: "Jumlah tidak valid — cek angka sebelum simpan." };
  }
  if (isPersonalOrCart && n >= 50) {
    if (n >= 500 && n % 100 === 0) {
      return {
        suspicious: true,
        warning: `Jumlah ${n} pcs terlihat seperti nominal harga (Rp ${n.toLocaleString("id-ID")}) — cek kembali!`,
      };
    }
    return {
      suspicious: true,
      warning: `Jumlah cukup besar (${n} pcs) — pastikan tidak salah dengar.`,
    };
  }
  return { suspicious: false, warning: "" };
}

export function resolveSpokenProduct(input: ResolveSpokenProductInput): StrictProductMatchResult {
  const list = Array.isArray(input.products) ? input.products : [];
  const aliasMap = input.aliasMap || {};
  const qSpoken = normalizeMatchText(input.spokenName || input.productName || "");
  const qAiName = normalizeMatchText(input.productName || input.spokenName || "");
  const spokenPrice = Math.max(0, Math.round(Number(input.spokenPrice) || 0));

  if (!list.length || (!qSpoken && !qAiName && !input.productId)) {
    return {
      status: "not_found",
      best: null,
      candidates: [],
      confidence: 0,
      source: "none",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId: false,
      reason: "Nama barang belum dikenali.",
    };
  }

  const finishWithProduct = (
    p: AssistantProduct,
    source: StrictProductMatchResult["source"],
    confidence: number,
    rejectedAiId = false,
    reason = "",
  ): StrictProductMatchResult => {
    const pm = checkPriceMismatch(spokenPrice, p.price);
    return {
      status: pm.mismatch ? "price_mismatch" : "matched",
      best: p,
      candidates: [{ product: p, score: confidence, reason: reason || source }],
      confidence: Number(confidence.toFixed(3)),
      source,
      priceMismatch: pm.mismatch,
      priceDiff: pm.diff,
      rejectedAiId,
      reason: pm.mismatch
        ? `Harga disebut Rp ${spokenPrice.toLocaleString("id-ID")}, di data Rp ${Number(p.price).toLocaleString("id-ID")}.`
        : reason,
    };
  };

  // 1. Exact learned store alias (from spokenName first, then productName)
  for (const key of [qSpoken, qAiName]) {
    if (key && aliasMap[key]) {
      const found = list.find((p) => p.id === aliasMap[key]);
      if (found) return finishWithProduct(found, "alias", 1, false, "Kamus alias toko");
    }
  }

  // 2. Exact barcode match
  if (qSpoken) {
    const byBarcode = list.find(
      (p) => Array.isArray(p.barcodes) && p.barcodes.some((bc) => normalizeMatchText(bc) === qSpoken),
    );
    if (byBarcode) return finishWithProduct(byBarcode, "barcode", 1, false, "Barcode cocok");
  }

  // 3. Exact normalized product name (check spokenName strictly!)
  if (qSpoken) {
    const exactSpoken = list.find((p) => normalizeMatchText(p.name) === qSpoken);
    if (exactSpoken) return finishWithProduct(exactSpoken, "exact", 1, false, "Nama sama persis");
  }

  // 4. Validate AI-provided productId against spokenName (NEVER blindly trust wrong AI productId!)
  let rejectedAiId = false;
  if (input.productId) {
    const byId = list.find((p) => p.id === input.productId);
    if (byId) {
      if (!qSpoken) {
        return finishWithProduct(byId, "verified_id", 0.9, false, "ID produk");
      }
      const pNorm = normalizeMatchText(byId.name);
      const idSim = similarityScore(qSpoken, pNorm);
      const spokenTokens = canonicalReceiptTokens(qSpoken);
      const prodTokens = canonicalReceiptTokens(byId.name);
      const sharedTokens = spokenTokens.filter((t) => prodTokens.includes(t));
      const hasConflictingBrandToken =
        spokenTokens.length >= 2 &&
        prodTokens.length >= 2 &&
        sharedTokens.length < spokenTokens.length &&
        spokenTokens.some((t) => !prodTokens.includes(t) && t.length >= 4 && !prodTokens.some((pt) => levenshtein(t, pt) <= 1));

      const idPm = checkPriceMismatch(spokenPrice, byId.price);
      if (idSim >= 0.78 && !hasConflictingBrandToken && !idPm.mismatch && !SHORT_GENERIC_TERMS.has(qSpoken)) {
        // Also ensure no other product is nearly tied
        const others = list
          .filter((p) => p.id !== byId.id)
          .map((p) => similarityScore(qSpoken, normalizeMatchText(p.name)))
          .sort((a, b) => b - a);
        if (!others.length || idSim - others[0] >= 0.14) {
          return finishWithProduct(byId, "verified_id", Math.min(0.96, idSim), false, "Cocok nama & ID");
        }
      } else {
        rejectedAiId = true;
      }
    } else {
      rejectedAiId = true;
    }
  }

  // 5. Score all products honestly (canonical tokens + similarity + generic category groups + spokenPrice!)
  const qUse = qSpoken || qAiName;
  const qTokens = canonicalReceiptTokens(qUse);
  const isGenericShort = SHORT_GENERIC_TERMS.has(qUse);
  const scored: StrictProductMatchResult["candidates"] = [];

  for (const p of list) {
    if (!p || !p.id || !p.name) continue;
    const pNorm = normalizeMatchText(p.name);
    const pTokens = canonicalReceiptTokens(p.name);
    const sim = similarityScore(qUse, pNorm);

    // Check token-level overlap & brand conflict (e.g., "teh pucuk" vs "teh gelas")
    let exactOrTypoHits = 0;
    let conflictingTokens = 0;
    for (const qt of qTokens) {
      const hit = pTokens.some(
        (pt) => pt === qt || (qt.length >= 4 && pt.length >= 4 && levenshtein(qt, pt) <= 1),
      );
      if (hit) exactOrTypoHits += 1;
      else if (qt.length >= 3) conflictingTokens += 1;
    }

    const gen = matchesGenericGroup(qUse, p);
    let score = sim;
    let reason = "Mirip nama";

    if (gen.matched) {
      score = Math.max(score, 0.58);
      if (score <= 0.62) reason = `Kategori "${gen.label}"`;
    }

    // Penalize wrong flavor/brand when user gave 2+ specific words and one clearly conflicts
    // Example: "teh pucuk" vs "teh gelas" -> "pucuk" conflicts with "gelas"!
    if (qTokens.length >= 2 && conflictingTokens > 0 && exactOrTypoHits < qTokens.length && !gen.matched) {
      score = Math.min(score, 0.52);
      reason = "Merek/varian beda";
    } else if (qTokens.length >= 2 && conflictingTokens > 0 && exactOrTypoHits > 0) {
      score = Math.min(score, 0.6);
      reason = "Merek/varian beda";
    }

    // Boost/adjust score softly when user explicitly mentioned a price
    if (spokenPrice > 0 && Number(p.price) > 0 && (score >= 0.45 || gen.matched)) {
      const bonus = priceSimilarityBonus(spokenPrice, p.price);
      score = Math.max(0, Math.min(0.95, score + bonus));
      if (bonus >= 0.15) reason = "Harga cocok";
    }

    if (score >= 0.44 || gen.matched) {
      scored.push({ product: p, score: Number(score.toFixed(3)), reason });
    }
  }

  // Sort by score desc, then price closeness if spokenPrice given, then name
  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
    if (spokenPrice > 0) {
      const da = Math.abs((Number(a.product.price) || 0) - spokenPrice);
      const db = Math.abs((Number(b.product.price) || 0) - spokenPrice);
      if (da !== db) return da - db;
    }
    return a.product.name.localeCompare(b.product.name);
  });

  if (scored.length === 0) {
    return {
      status: "not_found",
      best: null,
      candidates: [],
      confidence: 0,
      source: "none",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `"${input.spokenName || input.productName}" tidak ada di data produk.`,
    };
  }

  const top = scored[0];
  const second = scored[1];
  const gap = second ? top.score - second.score : 1;

  // Generic single-category queries (e.g., "permen karet" -> Big Babol) should ask user to confirm
  // instead of silently guessing, even if there's only 1 item in that category!
  if (top.reason.startsWith("Kategori ") && top.score < 0.72) {
    return {
      status: "ambiguous",
      best: null,
      candidates: scored.slice(0, 5),
      confidence: top.score,
      source: "generic",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `"${input.spokenName || input.productName}" tidak persis sama — maksudnya barang yang ini?`,
    };
  }

  // Brand/variant conflict (e.g., "teh pucuk" when only "Teh Gelas" exists) -> DO NOT auto-match!
  if (top.reason === "Merek/varian beda") {
    return {
      status: "ambiguous",
      best: null,
      candidates: scored.slice(0, 5),
      confidence: top.score,
      source: "fuzzy",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `"${input.spokenName || input.productName}" tidak ditemukan persis — pilih yang benar agar harga tidak salah.`,
    };
  }

  // Multiple variants/flavors matching a short generic word (e.g., "es krim" or "teh")
  if (isGenericShort && scored.length >= 2 && gap < 0.25) {
    return {
      status: "ambiguous",
      best: null,
      candidates: scored.slice(0, 5),
      confidence: top.score,
      source: "fuzzy",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `Ada ${scored.length} pilihan mirip "${input.spokenName || input.productName}" — pilih dulu.`,
    };
  }

  // Tight tie between top 2 candidates
  if (second && gap < 0.14 && top.score < 0.92) {
    return {
      status: "ambiguous",
      best: null,
      candidates: scored.slice(0, 5),
      confidence: top.score,
      source: "fuzzy",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `Mirip lebih dari 1 produk — pilih yang sesuai.`,
    };
  }

  // Low-confidence fuzzy hit -> ask to confirm rather than silently adding wrong product!
  if (top.score < 0.72) {
    return {
      status: "ambiguous",
      best: null,
      candidates: scored.slice(0, 5),
      confidence: top.score,
      source: "fuzzy",
      priceMismatch: false,
      priceDiff: 0,
      rejectedAiId,
      reason: `Belum yakin dengan "${input.spokenName || input.productName}" — konfirmasi pilihan dulu.`,
    };
  }

  return finishWithProduct(top.product, "fuzzy", top.score, rejectedAiId, "Cocok otomatis");
}

export interface ItemActionSafetySummary {
  allSafe: boolean;
  needsConfirmation: boolean;
  issues: string[];
  resolvedCount: number;
  ambiguousCount: number;
  notFoundCount: number;
  priceMismatchCount: number;
  qtySuspiciousCount: number;
}

export function evaluateActionItemsSafety(
  items: Array<{ spokenName?: string; productName?: string; productId?: string; qty?: number; spokenPrice?: number }>,
  products: AssistantProduct[],
  aliasMap: Record<string, string> = {},
): ItemActionSafetySummary {
  const list = Array.isArray(items) ? items : [];
  let resolvedCount = 0;
  let ambiguousCount = 0;
  let notFoundCount = 0;
  let priceMismatchCount = 0;
  let qtySuspiciousCount = 0;
  const issues: string[] = [];

  for (const it of list) {
    const res = resolveSpokenProduct({
      spokenName: it.spokenName || it.productName || "",
      productId: it.productId,
      productName: it.productName,
      spokenPrice: it.spokenPrice,
      products,
      aliasMap,
    });
    const qtyCheck = checkQtySanity(Number(it.qty) || 1, true);
    if (qtyCheck.suspicious) {
      qtySuspiciousCount += 1;
      issues.push(qtyCheck.warning);
    }
    if (res.status === "matched") {
      resolvedCount += 1;
    } else if (res.status === "price_mismatch") {
      priceMismatchCount += 1;
      issues.push(res.reason);
    } else if (res.status === "ambiguous") {
      ambiguousCount += 1;
      issues.push(res.reason);
    } else {
      notFoundCount += 1;
      issues.push(res.reason);
    }
  }

  const hasBlocker = ambiguousCount > 0 || notFoundCount > 0 || priceMismatchCount > 0 || qtySuspiciousCount > 0 || list.length === 0;
  return {
    allSafe: !hasBlocker,
    needsConfirmation: hasBlocker,
    issues,
    resolvedCount,
    ambiguousCount,
    notFoundCount,
    priceMismatchCount,
    qtySuspiciousCount,
  };
}

