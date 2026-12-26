export interface SatuanBeli {
  id: string;
  nama: string;
  isi: number;
}

export interface BelanjaCartItem {
  tempId: string;
  productId: string;
  produkNama: string;
  satuanId?: string;
  satuanNama: string;
  isi: number;
  jumlahBeli: number;
  hargaBeliSatuan: number;
  hargaJualBaru: number | null;
  qtyPcs: number;
  hppBaru: number;
  subtotal: number;
}

export interface ProdukLike {
  id: string;
  name: string;
  stock?: number;
  hpp?: number;
  price?: number;
  satuanBeliList?: SatuanBeli[];
}

export interface BarisBelanjaCalc {
  isiNum: number;
  jumlah: number;
  hargaSatuan: number;
  hargaJual: number;
  qtyPcs: number;
  hppBaru: number;
  subtotal: number;
  margin: number | null;
  profitPerPcs: number | null;
  profitTotal: number | null;
}

export interface RingkasanProfitCart {
  totalProfit: number;
  totalModalBerharga: number;
  marginPersen: number | null;
  jumlahItemBerharga: number;
}

export function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function hitungBarisBelanja(input: {
  isi: number | string;
  jumlahBeli: number | string;
  hargaBeliSatuan: number | string;
  hargaJualBaru?: number | string | null;
}): BarisBelanjaCalc {
  const isiNum = Math.max(1, Number(input.isi) || 1);
  const jumlah = Math.max(0, Number(input.jumlahBeli) || 0);
  const hargaSatuan = Math.max(0, Number(input.hargaBeliSatuan) || 0);
  const hargaJual = Math.max(0, Number(input.hargaJualBaru) || 0);
  const qtyPcs = roundQty(jumlah * isiNum);
  const hppBaru = isiNum > 0 ? Math.round(hargaSatuan / isiNum) : 0;
  const subtotal = Math.round(jumlah * hargaSatuan);
  const hasProfit = hppBaru > 0 && hargaJual > 0;
  const margin = hasProfit
    ? Math.round(((hargaJual - hppBaru) / hppBaru) * 100)
    : null;
  const profitPerPcs = hasProfit ? Math.round(hargaJual - hppBaru) : null;
  const profitTotal =
    hasProfit && qtyPcs > 0 ? Math.round(hargaJual * qtyPcs - subtotal) : null;

  return {
    isiNum,
    jumlah,
    hargaSatuan,
    hargaJual,
    qtyPcs,
    hppBaru,
    subtotal,
    margin,
    profitPerPcs,
    profitTotal,
  };
}

export function hitungRingkasanProfitCart(
  items: BelanjaCartItem[],
): RingkasanProfitCart {
  let totalProfit = 0;
  let totalModalBerharga = 0;
  let jumlahItemBerharga = 0;

  for (const it of items) {
    const hargaJual = Number(it.hargaJualBaru) || 0;
    const hppBaru = Number(it.hppBaru) || 0;
    const qtyPcs = Number(it.qtyPcs) || 0;
    const subtotal = Number(it.subtotal) || 0;
    if (hargaJual > 0 && hppBaru > 0 && qtyPcs > 0) {
      totalProfit += Math.round(hargaJual * qtyPcs - subtotal);
      totalModalBerharga += subtotal;
      jumlahItemBerharga += 1;
    }
  }

  const marginPersen =
    totalModalBerharga > 0
      ? Math.round((totalProfit / totalModalBerharga) * 100)
      : null;

  return { totalProfit, totalModalBerharga, marginPersen, jumlahItemBerharga };
}

export function konversiHargaSatuan(input: {
  hargaLama: number | string;
  isiLama: number | string;
  isiBaru: number | string;
  hppProduk?: number | string;
}): number {
  const isiLama = Math.max(1, Number(input.isiLama) || 1);
  const isiBaru = Math.max(1, Number(input.isiBaru) || 1);
  const hargaLama = Number(input.hargaLama) || 0;
  const hppProduk = Number(input.hppProduk) || 0;
  const pcsCost = hargaLama > 0 ? hargaLama / isiLama : hppProduk;
  return pcsCost > 0 ? Math.round(pcsCost * isiBaru) : 0;
}

export function ubahJumlahStep(current: number | string, delta: number): number {
  const n = Number(current) || 0;
  return Math.max(1, roundQty(n + delta));
}

export function updateCartItemPatch(
  item: BelanjaCartItem,
  patch: Partial<{
    satuanId: string;
    satuanNama: string;
    isi: number | string;
    jumlahBeli: number | string;
    hargaBeliSatuan: number | string;
    hargaJualBaru: number | string | null;
  }>,
): BelanjaCartItem {
  const nextSatuanId = patch.satuanId !== undefined ? patch.satuanId : item.satuanId;
  const nextSatuanNama = patch.satuanNama !== undefined ? patch.satuanNama : item.satuanNama;
  const nextIsi = patch.isi !== undefined ? patch.isi : item.isi;
  const nextJumlah = patch.jumlahBeli !== undefined ? patch.jumlahBeli : item.jumlahBeli;
  const nextHargaBeli =
    patch.hargaBeliSatuan !== undefined ? patch.hargaBeliSatuan : item.hargaBeliSatuan;
  const nextHargaJualRaw =
    patch.hargaJualBaru !== undefined ? patch.hargaJualBaru : item.hargaJualBaru;

  const calc = hitungBarisBelanja({
    isi: nextIsi,
    jumlahBeli: nextJumlah,
    hargaBeliSatuan: nextHargaBeli,
    hargaJualBaru: nextHargaJualRaw,
  });

  return {
    ...item,
    satuanId: nextSatuanId,
    satuanNama: nextSatuanNama,
    isi: calc.isiNum,
    jumlahBeli: calc.jumlah,
    hargaBeliSatuan: calc.hargaSatuan,
    hargaJualBaru: calc.hargaJual > 0 ? calc.hargaJual : null,
    qtyPcs: calc.qtyPcs,
    hppBaru: calc.hppBaru,
    subtotal: calc.subtotal,
  };
}

export function terapkanBelanjaKeProduk<T extends ProdukLike>(
  products: T[],
  items: BelanjaCartItem[],
): T[] {
  const agg = new Map<
    string,
    { addStock: number; hppBaru: number; hargaJualBaru: number | null }
  >();
  for (const it of items) {
    const prev = agg.get(it.productId);
    agg.set(it.productId, {
      addStock: roundQty((prev ? prev.addStock : 0) + (Number(it.qtyPcs) || 0)),
      hppBaru: it.hppBaru,
      hargaJualBaru: it.hargaJualBaru
        ? Number(it.hargaJualBaru)
        : prev
          ? prev.hargaJualBaru
          : null,
    });
  }

  return products.map((p) => {
    const info = agg.get(p.id);
    if (!info) return p;
    return {
      ...p,
      stock: roundQty((Number(p.stock) || 0) + info.addStock),
      hpp: info.hppBaru,
      price: info.hargaJualBaru ? info.hargaJualBaru : p.price,
    };
  });
}
