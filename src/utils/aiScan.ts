export interface ScanProductLite {
  id: string;
  name: string;
  category?: string;
  price?: number;
  jenisSaldo?: string;
  isTarikTunai?: boolean;
  variablePrice?: boolean;
}

export interface CompactCatalogItem {
  id: string;
  name: string;
  category?: string;
  price?: number;
}

export interface RawAiDetection {
  productId?: string;
  name?: string;
  qty?: number;
  confidence?: string;
  note?: string;
}

export interface NormalizedAiDetection {
  productId: string;
  name: string;
  price: number;
  category: string;
  qty: number;
  confidence: "tinggi" | "sedang" | "rendah";
  note: string;
  checked: boolean;
}

export interface UnmatchedAiItem {
  label: string;
  qty: number;
}

export function compactCatalogForAi(products: ScanProductLite[]): CompactCatalogItem[] {
  const out: CompactCatalogItem[] = [];
  for (const p of Array.isArray(products) ? products : []) {
    if (!p || !p.id || !p.name) continue;
    if (p.jenisSaldo === "topup" || p.jenisSaldo === "tariktunai" || p.isTarikTunai) continue;
    const item: CompactCatalogItem = {
      id: String(p.id).trim(),
      name: String(p.name).trim().slice(0, 80),
    };
    if (p.category) item.category = String(p.category).trim().slice(0, 40);
    if (Number.isFinite(Number(p.price)) && Number(p.price) > 0) {
      item.price = Math.round(Number(p.price));
    }
    out.push(item);
    if (out.length >= 1000) break;
  }
  return out;
}

function normalizeConfidence(val?: string): "tinggi" | "sedang" | "rendah" {
  const c = String(val || "").toLowerCase().trim();
  if (c === "tinggi" || c === "high") return "tinggi";
  if (c === "rendah" || c === "low") return "rendah";
  return "sedang";
}

function confidenceRank(c: "tinggi" | "sedang" | "rendah"): number {
  return c === "rendah" ? 0 : c === "sedang" ? 1 : 2;
}

export function normalizeAiScanDetections(
  rawItems: RawAiDetection[],
  products: ScanProductLite[]
): NormalizedAiDetection[] {
  const byId = new Map<string, ScanProductLite>();
  const byName = new Map<string, ScanProductLite>();
  for (const p of Array.isArray(products) ? products : []) {
    if (!p || !p.id || !p.name) continue;
    byId.set(String(p.id), p);
    const key = String(p.name).trim().toLowerCase();
    if (key && !byName.has(key)) byName.set(key, p);
  }

  const merged = new Map<string, NormalizedAiDetection>();
  for (const raw of Array.isArray(rawItems) ? rawItems : []) {
    if (!raw || typeof raw !== "object") continue;
    const prod =
      (raw.productId && byId.get(String(raw.productId))) ||
      (raw.name && byName.get(String(raw.name).trim().toLowerCase())) ||
      null;
    if (!prod) continue;

    const rawQty = Math.round(Number(raw.qty) || 1);
    const qty = Math.min(99, Math.max(1, rawQty));
    const conf = normalizeConfidence(raw.confidence);
    const note = String(raw.note || "").trim().slice(0, 100);

    const existing = merged.get(prod.id);
    if (existing) {
      existing.qty = Math.min(99, existing.qty + qty);
      if (confidenceRank(conf) < confidenceRank(existing.confidence)) {
        existing.confidence = conf;
        existing.checked = conf !== "rendah";
      }
      if (note && !existing.note) existing.note = note;
    } else {
      merged.set(prod.id, {
        productId: prod.id,
        name: prod.name,
        price: Math.max(0, Math.round(Number(prod.price) || 0)),
        category: String(prod.category || ""),
        qty,
        confidence: conf,
        note,
        checked: conf !== "rendah",
      });
    }
  }

  return Array.from(merged.values());
}

export function normalizeUnmatchedItems(rawUnmatched: unknown[]): UnmatchedAiItem[] {
  const out: UnmatchedAiItem[] = [];
  for (const item of Array.isArray(rawUnmatched) ? rawUnmatched : []) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { label?: unknown; qty?: unknown };
    const label = String(rec.label || "").trim().slice(0, 80);
    if (!label) continue;
    const qty = Math.min(99, Math.max(1, Math.round(Number(rec.qty) || 1)));
    out.push({ label, qty });
    if (out.length >= 20) break;
  }
  return out;
}
