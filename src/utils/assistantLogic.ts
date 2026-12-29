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
  | "learn_alias";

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
    actionType === "update_product_price"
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



