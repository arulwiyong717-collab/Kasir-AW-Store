export interface CashBreathInput {
  totalCash: number;
  consignmentDebt: number;
  supplierDebt: number;
  externalDebtTotal: number;
  nearTermExternalDebt: number;
  avgDailyOutflow?: number;
  bufferDays?: number;
}

export interface CashBreathResult {
  totalCash: number;
  lockedObligations: number;
  consignmentDebt: number;
  supplierDebt: number;
  externalDebtTotal: number;
  nearTermExternalDebt: number;
  uangNapas: number;
  uangNapasMinimal: number;
  surplusOverMin: number;
  status: "aman" | "tipis" | "minus";
}

export interface OwnerAllowanceInput {
  labaBersih: number;
  hppPrive: number;
  tarikTunaiPemilik: number;
}

export interface OwnerAllowanceResult {
  labaBersih: number;
  hppPrive: number;
  tarikTunaiPemilik: number;
  totalTerpakai: number;
  jatahAmanTarik: number;
  isOverdrawn: boolean;
}

export interface WithdrawalSimInput {
  amount: number;
  cashBreath: CashBreathResult;
  ownerAllowance: OwnerAllowanceResult;
}

export interface WithdrawalSimResult {
  amount: number;
  sisaTotalCash: number;
  sisaUangNapas: number;
  coveredByProfit: number;
  dipsIntoCapital: number;
  status: "aman" | "hati_hati" | "kritis";
  headline: string;
  advice: string;
}

export interface LoanOfferInput {
  principal: number;
  interestRatePercent: number;
  interestMode: "flat_monthly" | "flat_total" | "total_repay";
  tenorMonths: number;
  totalRepayOverride?: number;
  currentTotalCash: number;
  avgMonthlyNetProfit: number;
}

export interface LoanOfferResult {
  principal: number;
  tenorMonths: number;
  totalBunga: number;
  totalBayar: number;
  cicilanPerBulan: number;
  newStoreCash: number;
  ratioToProfitPercent: number;
  verdict: "aman" | "berat" | "bahaya";
  headline: string;
  advice: string;
}

export interface RadarProduct {
  id: string;
  name: string;
  stock: number;
  hpp: number;
  price: number;
  trackStock?: boolean;
  stokMinimal?: number;
  qtySoldPeriod: number;
  periodDays: number;
}

export interface StockRadarItem {
  id: string;
  name: string;
  stock: number;
  hpp: number;
  price: number;
  marginPerPcs: number;
  avgDailySold: number;
  daysLeft: number | null;
  stockValue: number;
  reason: string;
}

export interface StockRadarResult {
  priorityBuy: StockRadarItem[];
  holdBack: StockRadarItem[];
}

function n(v: unknown): number {
  const num = Number(v);
  return Number.isFinite(num) ? num : 0;
}

export function detectShrinkageReason(note: string | undefined | null): boolean {
  const s = String(note || "").toLowerCase();
  return /\b(rusak|pecah|bocor|busuk|basi|hilang|kedaluwarsa|kadaluarsa|expired|exp|sobek|hancur|tumpah|susut|dimakan tikus|cacat)\b/.test(s);
}

export function computeCashBreath(input: CashBreathInput): CashBreathResult {
  const totalCash = Math.round(n(input.totalCash));
  const consignmentDebt = Math.max(0, Math.round(n(input.consignmentDebt)));
  const supplierDebt = Math.max(0, Math.round(n(input.supplierDebt)));
  const externalDebtTotal = Math.max(0, Math.round(n(input.externalDebtTotal)));
  const nearTermExternalDebt = Math.max(0, Math.round(n(input.nearTermExternalDebt)));
  const lockedObligations = consignmentDebt + supplierDebt + nearTermExternalDebt;
  const uangNapas = totalCash - lockedObligations;
  const bufferDays = Math.max(1, Math.min(30, Math.round(n(input.bufferDays) || 5)));
  const avgDailyOutflow = Math.max(0, Math.round(n(input.avgDailyOutflow)));
  const uangNapasMinimal = avgDailyOutflow * bufferDays;
  const surplusOverMin = uangNapas - uangNapasMinimal;

  let status: CashBreathResult["status"] = "aman";
  if (uangNapas < 0) status = "minus";
  else if (uangNapasMinimal > 0 && uangNapas < uangNapasMinimal) status = "tipis";
  else if (uangNapas < 300000) status = "tipis";

  return {
    totalCash,
    lockedObligations,
    consignmentDebt,
    supplierDebt,
    externalDebtTotal,
    nearTermExternalDebt,
    uangNapas,
    uangNapasMinimal,
    surplusOverMin,
    status,
  };
}

export function computeOwnerSafeAllowance(input: OwnerAllowanceInput): OwnerAllowanceResult {
  const labaBersih = Math.round(n(input.labaBersih));
  const hppPrive = Math.max(0, Math.round(n(input.hppPrive)));
  const tarikTunaiPemilik = Math.max(0, Math.round(n(input.tarikTunaiPemilik)));
  const totalTerpakai = hppPrive + tarikTunaiPemilik;
  const jatahAmanTarik = labaBersih - totalTerpakai;
  return {
    labaBersih,
    hppPrive,
    tarikTunaiPemilik,
    totalTerpakai,
    jatahAmanTarik,
    isOverdrawn: jatahAmanTarik < 0,
  };
}

export function simulateWithdrawal(input: WithdrawalSimInput): WithdrawalSimResult {
  const amount = Math.max(0, Math.round(n(input.amount)));
  const sisaTotalCash = input.cashBreath.totalCash - amount;
  const sisaUangNapas = input.cashBreath.uangNapas - amount;
  const availProfit = Math.max(0, input.ownerAllowance.jatahAmanTarik);
  const coveredByProfit = Math.min(amount, availProfit);
  const dipsIntoCapital = Math.max(0, amount - availProfit);

  let status: WithdrawalSimResult["status"] = "aman";
  let headline = "Aman diambil dari jatah profit";
  let advice = "Uang napas toko masih cukup untuk operasional harian dan kewajiban terdekat.";

  if (sisaTotalCash < 0 || sisaUangNapas < 0) {
    status = "kritis";
    headline = sisaTotalCash < 0
      ? "Kas fisik tidak mencukupi"
      : "Uang napas jadi minus (menyentuh titipan/utang dekat)";
    advice = "Kalau memang mendesak ditagih, pertimbangkan cicil sebagian dulu atau tahan kulakan barang lambat laku sampai perputaran kembali normal.";
  } else if (dipsIntoCapital > 0 || (input.cashBreath.uangNapasMinimal > 0 && sisaUangNapas < input.cashBreath.uangNapasMinimal)) {
    status = "hati_hati";
    headline = dipsIntoCapital > 0
      ? "Boleh diambil, tapi sebagian memakai modal toko"
      : "Boleh diambil, tapi uang napas jadi tipis";
    advice = "Setelah pengambilan ini, lindungi stok paling cepat laku dulu dan tunda belanja barang baru sampai profit menutup selisihnya.";
  }

  return {
    amount,
    sisaTotalCash,
    sisaUangNapas,
    coveredByProfit,
    dipsIntoCapital,
    status,
    headline,
    advice,
  };
}

export function simulateLoanOffer(input: LoanOfferInput): LoanOfferResult {
  const principal = Math.max(0, Math.round(n(input.principal)));
  const tenorMonths = Math.max(1, Math.round(n(input.tenorMonths) || 1));
  const rate = Math.max(0, n(input.interestRatePercent));

  let totalBayar = principal;
  if (input.interestMode === "total_repay" && n(input.totalRepayOverride) >= principal) {
    totalBayar = Math.round(n(input.totalRepayOverride));
  } else if (input.interestMode === "flat_total") {
    totalBayar = Math.round(principal + (principal * rate) / 100);
  } else {
    totalBayar = Math.round(principal + ((principal * rate) / 100) * tenorMonths);
  }

  const totalBunga = Math.max(0, totalBayar - principal);
  const cicilanPerBulan = Math.round(totalBayar / tenorMonths);
  const newStoreCash = Math.round(n(input.currentTotalCash)) + principal;
  const avgProfit = Math.round(n(input.avgMonthlyNetProfit));
  const ratioToProfitPercent = avgProfit > 0 ? Math.round((cicilanPerBulan / avgProfit) * 100) : cicilanPerBulan > 0 ? 999 : 0;

  let verdict: LoanOfferResult["verdict"] = "aman";
  let headline = "Cicilan masih dalam batas aman";
  let advice = "Rasio cicilan di bawah 30% laba bersih rata-rata. Pastikan uang pinjaman diputar ke stok laris, bukan untuk konsumsi.";

  if (avgProfit <= 0 || ratioToProfitPercent > 60) {
    verdict = "bahaya";
    headline = avgProfit <= 0
      ? "Berisiko tinggi: laba bersih belum tercatat positif"
      : "Berisiko tinggi: cicilan memakan >60% laba bersih";
    advice = "Walau kas toko langsung bertambah, cicilan berpotensi mencekik putaran stok bulan depan. Cari tenor lebih panjang, nominal lebih kecil, atau tunda pinjaman.";
  } else if (ratioToProfitPercent > 30) {
    verdict = "berat";
    headline = "Cukup berat: cicilan 30–60% dari laba bersih";
    advice = "Masih bisa jalan jika uang pinjaman langsung menghasilkan margin tambahan (misal kulakan barang cepat laku). Sisakan ruang untuk kebutuhan mendadak.";
  }

  return {
    principal,
    tenorMonths,
    totalBunga,
    totalBayar,
    cicilanPerBulan,
    newStoreCash,
    ratioToProfitPercent,
    verdict,
    headline,
    advice,
  };
}

export function buildStockRadar(products: RadarProduct[], limit = 6): StockRadarResult {
  const priorityBuy: StockRadarItem[] = [];
  const holdBack: StockRadarItem[] = [];

  for (const p of products || []) {
    if (!p || p.trackStock === false) continue;
    const stock = Math.max(0, n(p.stock));
    const hpp = Math.max(0, n(p.hpp));
    const price = Math.max(0, n(p.price));
    const periodDays = Math.max(1, n(p.periodDays) || 30);
    const sold = Math.max(0, n(p.qtySoldPeriod));
    const avgDailySold = sold / periodDays;
    const minStock = p.stokMinimal !== undefined ? Math.max(0, n(p.stokMinimal)) : 3;
    const daysLeft = avgDailySold > 0 ? Math.round((stock / avgDailySold) * 10) / 10 : null;
    const stockValue = Math.round(stock * hpp);
    const marginPerPcs = Math.max(0, price - hpp);

    if (sold > 0 && (stock <= minStock || (daysLeft !== null && daysLeft <= 7))) {
      priorityBuy.push({
        id: p.id,
        name: p.name,
        stock,
        hpp,
        price,
        marginPerPcs,
        avgDailySold: Math.round(avgDailySold * 100) / 100,
        daysLeft,
        stockValue,
        reason: stock <= 0
          ? `Habis! Laku ${sold} pcs/${periodDays} hr`
          : `Sisa ~${Math.max(1, Math.round(daysLeft ?? 1))} hr lagi (${sold} laku/${periodDays} hr)`,
      });
    } else if (stock > 0 && ((sold === 0 && stockValue >= 20000) || (daysLeft !== null && daysLeft >= 45 && stockValue >= 30000))) {
      holdBack.push({
        id: p.id,
        name: p.name,
        stock,
        hpp,
        price,
        marginPerPcs,
        avgDailySold: Math.round(avgDailySold * 100) / 100,
        daysLeft,
        stockValue,
        reason: sold === 0
          ? `Belum laku ${periodDays} hr (${stock} pcs mengendap)`
          : `Stok cukup ~${Math.round(daysLeft ?? 45)} hr (${stock} pcs)`,
      });
    }
  }

  priorityBuy.sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0) || b.avgDailySold - a.avgDailySold);
  holdBack.sort((a, b) => b.stockValue - a.stockValue);

  return {
    priorityBuy: priorityBuy.slice(0, limit),
    holdBack: holdBack.slice(0, limit),
  };
}
