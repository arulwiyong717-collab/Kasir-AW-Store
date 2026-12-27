// Pure JS Code 128B encoder + internal barcode helper for offline price/shelf labels.
// Pattern widths alternate bar, space, bar, space, bar, space (stop has 7 elements).
export const CODE128_PATTERNS: readonly string[] = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232","2331112",
];

export interface Code128Encoded {
  text: string;
  codes: number[];
  checksum: number;
  bars: Array<{ x: number; w: number }>;
  totalModules: number;
}

export function sanitizeCode128Text(input: string): string {
  return String(input || "")
    .replace(/[^\x20-\x7E]/g, "")
    .trim();
}

export function encodeCode128B(rawText: string): Code128Encoded {
  const text = sanitizeCode128Text(rawText);
  if (!text) {
    return { text: "", codes: [], checksum: 0, bars: [], totalModules: 0 };
  }
  const START_B = 104;
  const STOP = 106;
  const codes: number[] = [START_B];
  let sum = START_B;
  for (let i = 0; i < text.length; i++) {
    const val = text.charCodeAt(i) - 32;
    codes.push(val);
    sum += val * (i + 1);
  }
  const checksum = sum % 103;
  codes.push(checksum, STOP);

  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 0;
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let i = 0; i < pattern.length; i++) {
      const w = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x: cursor, w });
      }
      cursor += w;
    }
  }
  return { text, codes, checksum, bars, totalModules: cursor };
}

export function generateInternalBarcode(
  existingBarcodes: Iterable<string>,
  prefix = "AW",
  startNumber = 1001,
): string {
  const used = new Set<string>();
  for (const b of existingBarcodes) {
    const clean = sanitizeCode128Text(b).toUpperCase();
    if (clean) used.add(clean);
  }
  const pfx = sanitizeCode128Text(prefix).toUpperCase() || "AW";
  const re = new RegExp(`^${pfx.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`);
  let maxNum = startNumber - 1;
  for (const b of used) {
    const m = b.match(re);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let candidateNum = maxNum + 1;
  while (used.has(`${pfx}${String(candidateNum).padStart(5, "0")}`)) {
    candidateNum++;
  }
  return `${pfx}${String(candidateNum).padStart(5, "0")}`;
}

export interface LabelPreset {
  id: "kecil" | "rak" | "a4";
  label: string;
  widthMm: number;
  heightMm: number;
  columns: number;
}

export const LABEL_PRESETS: readonly LabelPreset[] = [
  { id: "kecil", label: "Stiker Kecil (33×18 mm)", widthMm: 33, heightMm: 18, columns: 5 },
  { id: "rak", label: "Label Rak (55×30 mm)", widthMm: 55, heightMm: 30, columns: 3 },
  { id: "a4", label: "Kertas A4 Grid (63×34 mm)", widthMm: 63, heightMm: 34, columns: 3 },
];

export interface LabelSelectionItem {
  id: string;
  name: string;
  price: number;
  barcode: string;
  qty: number;
  category?: string;
}

export function expandLabelQueue(items: LabelSelectionItem[]): LabelSelectionItem[] {
  const out: LabelSelectionItem[] = [];
  for (const item of items) {
    const count = Math.max(0, Math.min(200, Math.floor(Number(item.qty) || 0)));
    for (let i = 0; i < count; i++) {
      out.push(item);
    }
  }
  return out;
}
