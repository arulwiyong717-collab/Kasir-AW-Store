// Pure formatting helpers for neat thermal receipts (32-col ESC/POS) and WhatsApp receipts.

export interface StoreReceiptInfo {
  namaToko?: string;
  alamatToko?: string;
  telpToko?: string;
  catatanStruk?: string;
  logoToko?: string;
}

export interface ReceiptItem {
  name: string;
  qty: number;
  price: number;
  satuanNama?: string | null;
}

export interface ReceiptTx {
  id?: string;
  time: string;
  kasir?: string | null;
  items: ReceiptItem[];
  subtotal?: number;
  discountAmount?: number;
  total: number;
  metodeBayar?: string;
  cash?: number;
  change?: number;
}

export function fmtRupiahPlain(n: number): string {
  const num = Math.round(Number(n) || 0);
  const abs = Math.abs(num).toLocaleString("id-ID");
  return `${num < 0 ? "-" : ""}Rp${abs}`;
}

export function wrapThermalText(text: string, width = 32): string[] {
  const w = Math.max(8, width);
  const raw = String(text || "").replace(/\r/g, "");
  const out: string[] = [];
  for (const para of raw.split("\n")) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let line = "";
    for (const word of words) {
      if (!line) {
        if (word.length <= w) {
          line = word;
        } else {
          for (let i = 0; i < word.length; i += w) {
            out.push(word.slice(i, i + w));
          }
          line = "";
        }
      } else if (line.length + 1 + word.length <= w) {
        line += " " + word;
      } else {
        out.push(line);
        if (word.length <= w) {
          line = word;
        } else {
          for (let i = 0; i < word.length; i += w) {
            out.push(word.slice(i, i + w));
          }
          line = "";
        }
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export function formatTwoCol(left: string, right: string, width = 32): string {
  const w = Math.max(8, width);
  const r = String(right || "");
  let l = String(left || "");
  const maxLeft = Math.max(1, w - r.length - 1);
  if (l.length > maxLeft) {
    l = l.slice(0, maxLeft);
  }
  const spaces = Math.max(1, w - l.length - r.length);
  return l + " ".repeat(spaces) + r;
}

export function receiptNotaNumber(tx: ReceiptTx): string {
  const d = new Date(tx.time || Date.now());
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = Number.isNaN(d.getTime())
    ? ""
    : `${pad(d.getDate())}${pad(d.getMonth() + 1)}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const tail = String(tx.id || "").replace(/[^a-zA-Z0-9]/g, "").slice(-4).toUpperCase() || "0000";
  return stamp ? `AW-${stamp}-${tail}` : `AW-${tail}`;
}

export function computeReceiptSubtotal(tx: ReceiptTx): number {
  if (typeof tx.subtotal === "number" && tx.subtotal > 0) return tx.subtotal;
  const fromItems = (tx.items || []).reduce(
    (s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 0),
    0,
  );
  return fromItems || (Number(tx.total) || 0) + (Number(tx.discountAmount) || 0);
}

export function buildThermalReceiptSections(
  tx: ReceiptTx,
  storeInfo: StoreReceiptInfo,
  metodeLabel: string,
  width = 32,
): { header: string[]; meta: string[]; items: string[]; totals: string[]; footer: string[] } {
  const nama = (storeInfo.namaToko || "AW STORE").toUpperCase();
  const header: string[] = [...wrapThermalText(nama, width)];
  if (storeInfo.alamatToko) header.push(...wrapThermalText(storeInfo.alamatToko, width));
  if (storeInfo.telpToko) header.push(...wrapThermalText(`Telp/WA: ${storeInfo.telpToko}`, width));

  const tgl = new Date(tx.time);
  const tglStr = Number.isNaN(tgl.getTime())
    ? String(tx.time || "")
    : tgl.toLocaleString("id-ID", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
  const meta: string[] = [
    formatTwoCol("No", receiptNotaNumber(tx), width),
    formatTwoCol("Tgl", tglStr, width),
  ];
  if (tx.kasir) meta.push(formatTwoCol("Kasir", tx.kasir, width));

  const items: string[] = [];
  for (const i of tx.items || []) {
    const label = i.satuanNama ? `${i.name} (${i.satuanNama})` : i.name;
    items.push(...wrapThermalText(label, width));
    items.push(
      formatTwoCol(
        `${i.qty} x ${fmtRupiahPlain(i.price)}`,
        fmtRupiahPlain((Number(i.price) || 0) * (Number(i.qty) || 0)),
        width,
      ),
    );
  }

  const subtotal = computeReceiptSubtotal(tx);
  const diskon = Math.max(0, Number(tx.discountAmount) || 0);
  const isTunai = !tx.metodeBayar || tx.metodeBayar === "tunai";
  const totals: string[] = [formatTwoCol("Subtotal", fmtRupiahPlain(subtotal), width)];
  if (diskon > 0) totals.push(formatTwoCol("Diskon", `-${fmtRupiahPlain(diskon)}`, width));
  totals.push(formatTwoCol("TOTAL", fmtRupiahPlain(tx.total), width));
  totals.push(formatTwoCol("Metode", isTunai ? "Tunai" : metodeLabel, width));
  if (isTunai) {
    totals.push(formatTwoCol("Bayar", fmtRupiahPlain(tx.cash ?? tx.total), width));
    totals.push(formatTwoCol("Kembali", fmtRupiahPlain(tx.change ?? 0), width));
  }

  const footerText = (storeInfo.catatanStruk || "").trim() || "Terima kasih telah berbelanja!";
  const footer = wrapThermalText(footerText, width);

  return { header, meta, items, totals, footer };
}
