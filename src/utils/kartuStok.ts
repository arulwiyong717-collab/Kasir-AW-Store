// Pure helpers for Kartu Stok (per-product stock mutation ledger) and
// grouped Purchase History (per Toko/Supplier, Kategori, or Nota/Tanggal).

export interface PurchaseRow {
  id: string;
  waktu: string;
  produkId?: string;
  produkNama: string;
  supplierId?: string | null;
  supplierNama?: string;
  qty: number;
  hpp: number;
  totalBiaya?: number;
  noNota?: string;
  satuanNama?: string;
  jumlahBeli?: number;
  isi?: number;
  hargaJualBaru?: number | null;
  kategori?: string;
}

export interface ProductLite {
  id: string;
  name?: string;
  category?: string;
  stock?: number;
}

export interface NotaGroup {
  key: string;
  label: string;
  tanggal: string;
  noNota: string;
  supplierNama: string;
  totalBiaya: number;
  totalQty: number;
  items: PurchaseRow[];
}

export interface PurchaseGroup {
  key: string;
  label: string;
  totalBiaya: number;
  totalQty: number;
  itemCount: number;
  notaCount: number;
  lastWaktu: string;
  notas: NotaGroup[];
  items: PurchaseRow[];
}

export function enrichPurchaseRows(
  rows: PurchaseRow[],
  products: ProductLite[],
): Array<PurchaseRow & { kategori: string; supplierLabel: string }> {
  const prodMap = new Map<string, ProductLite>();
  for (const p of products || []) prodMap.set(p.id, p);
  return (rows || []).map((r) => {
    const prod = r.produkId ? prodMap.get(r.produkId) : undefined;
    const kategori = (r.kategori || (prod && prod.category) || "Umum").trim() || "Umum";
    const supplierLabel = (r.supplierNama || "").trim() || "Tanpa Toko / Supplier";
    return { ...r, kategori, supplierLabel };
  });
}

function makeNotaKey(r: PurchaseRow & { supplierLabel: string }): string {
  const dateKey = (r.waktu || "").slice(0, 10) || "-";
  const nota = (r.noNota || "").trim();
  if (nota) return `${dateKey}|${r.supplierLabel}|nota:${nota}`;
  // Group items saved in the same minute from the same supplier as 1 shopping trip
  const minuteKey = (r.waktu || "").slice(0, 16) || dateKey;
  return `${minuteKey}|${r.supplierLabel}`;
}

export function groupPurchaseHistory(
  rows: PurchaseRow[],
  products: ProductLite[],
  mode: "supplier" | "kategori" | "nota",
): PurchaseGroup[] {
  const enriched = enrichPurchaseRows(rows, products).sort(
    (a, b) => new Date(b.waktu || 0).getTime() - new Date(a.waktu || 0).getTime(),
  );

  const map = new Map<string, PurchaseGroup>();
  const ensure = (key: string, label: string, waktu: string) => {
    if (!map.has(key)) {
      map.set(key, {
        key,
        label,
        totalBiaya: 0,
        totalQty: 0,
        itemCount: 0,
        notaCount: 0,
        lastWaktu: waktu || "",
        notas: [],
        items: [],
      });
    }
    return map.get(key)!;
  };

  for (const r of enriched) {
    const biaya = Number(r.totalBiaya) || (Number(r.hpp) || 0) * (Number(r.qty) || 0);
    const qty = Number(r.qty) || 0;
    const key =
      mode === "supplier"
        ? `sup:${r.supplierLabel.toLowerCase()}`
        : mode === "kategori"
          ? `kat:${r.kategori.toLowerCase()}`
          : `tgl:${(r.waktu || "").slice(0, 10) || "-"}`;
    const label =
      mode === "supplier"
        ? r.supplierLabel
        : mode === "kategori"
          ? r.kategori
          : (r.waktu || "").slice(0, 10) || "-";

    const grp = ensure(key, label, r.waktu);
    grp.totalBiaya += biaya;
    grp.totalQty += qty;
    grp.itemCount += 1;
    if (!grp.lastWaktu || new Date(r.waktu).getTime() > new Date(grp.lastWaktu).getTime()) {
      grp.lastWaktu = r.waktu;
    }
    grp.items.push(r);
  }

  const groups = Array.from(map.values()).map((g) => {
    const notaMap = new Map<string, NotaGroup>();
    for (const r of g.items as Array<PurchaseRow & { supplierLabel: string }>) {
      const nk = makeNotaKey(r);
      const dateKey = (r.waktu || "").slice(0, 10) || "-";
      const biaya = Number(r.totalBiaya) || (Number(r.hpp) || 0) * (Number(r.qty) || 0);
      if (!notaMap.has(nk)) {
        notaMap.set(nk, {
          key: nk,
          label: r.noNota ? `Nota ${r.noNota}` : r.supplierLabel,
          tanggal: dateKey,
          noNota: (r.noNota || "").trim(),
          supplierNama: r.supplierLabel,
          totalBiaya: 0,
          totalQty: 0,
          items: [],
        });
      }
      const ng = notaMap.get(nk)!;
      ng.totalBiaya += biaya;
      ng.totalQty += Number(r.qty) || 0;
      ng.items.push(r);
    }
    const notas = Array.from(notaMap.values()).sort((a, b) => {
      const ta = new Date(a.items[0]?.waktu || 0).getTime();
      const tb = new Date(b.items[0]?.waktu || 0).getTime();
      return tb - ta;
    });
    return { ...g, notas, notaCount: notas.length };
  });

  if (mode === "nota") {
    return groups.sort((a, b) => b.key.localeCompare(a.key));
  }
  return groups.sort((a, b) => {
    const dt = new Date(b.lastWaktu || 0).getTime() - new Date(a.lastWaktu || 0).getTime();
    if (dt !== 0) return dt;
    return b.totalBiaya - a.totalBiaya;
  });
}

export type MutasiJenis =
  | "masuk"
  | "keluar"
  | "pribadi"
  | "opname"
  | "retur"
  | "edit"
  | "hapus";

export interface StockEventInput {
  id: string;
  waktu: string;
  produkId: string;
  jenis: MutasiJenis;
  delta: number; // positive = in, negative = out
  sumber: string;
  keterangan?: string;
}

export interface StockLedgerRow extends StockEventInput {
  saldoSebelum: number;
  saldoSetelah: number;
}

export interface StockLedgerSummary {
  rows: StockLedgerRow[];
  totalMasuk: number;
  totalKeluar: number;
  saldoAwalPerkiraan: number;
  saldoAkhir: number;
}

// Reconstructs running balance backwards from `currentStock` so Kartu Stok stays
// accurate immediately even for products that already existed before mutation logging.
export function buildKartuStokLedger(
  productId: string,
  currentStock: number,
  events: StockEventInput[],
): StockLedgerSummary {
  const filtered = (events || [])
    .filter((e) => e && e.produkId === productId && Number(e.delta) !== 0)
    .sort((a, b) => new Date(b.waktu || 0).getTime() - new Date(a.waktu || 0).getTime());

  let runningAfter = Number(currentStock) || 0;
  let totalMasuk = 0;
  let totalKeluar = 0;
  const rows: StockLedgerRow[] = [];

  for (const ev of filtered) {
    const delta = Number(ev.delta) || 0;
    const saldoSetelah = runningAfter;
    const saldoSebelum = saldoSetelah - delta;
    if (delta > 0) totalMasuk += delta;
    else totalKeluar += Math.abs(delta);
    rows.push({
      ...ev,
      delta,
      saldoSebelum,
      saldoSetelah,
    });
    runningAfter = saldoSebelum;
  }

  return {
    rows,
    totalMasuk,
    totalKeluar,
    saldoAwalPerkiraan: runningAfter,
    saldoAkhir: Number(currentStock) || 0,
  };
}
