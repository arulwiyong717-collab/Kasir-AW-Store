export interface TutupBukuSlot {
  id: string;
  label: string;
  mode: 'pct' | 'fixed';
  value: number;
  sourcePocket: 'cash' | 'digital';
  destPocket: 'cash' | 'digital';
  targetWalletId?: string;
  enabled: boolean;
}

export interface TutupBukuAllocation extends TutupBukuSlot {
  autoAmount: number;
  amount: number;
  overridden: boolean;
}

export interface WalletLike {
  id: string;
  name: string;
  linkedToStore?: boolean;
  cash?: number;
  digital?: number;
  total?: number;
}

export const STORE_WALLET_ID = 'store-aw';

export function computeTutupBukuAllocations(
  basisProfit: number,
  slots: TutupBukuSlot[],
  overrides: Record<string, number | string | null | undefined> = {},
): TutupBukuAllocation[] {
  const basis = Math.max(0, Math.round(Number(basisProfit) || 0));
  const list = Array.isArray(slots) ? slots : [];
  const ov = overrides && typeof overrides === 'object' ? overrides : {};

  let fixedSum = 0;
  if (basis > 0) {
    list.forEach((s) => {
      if (!s || !s.enabled || s.mode !== 'fixed') return;
      fixedSum += Math.max(0, Math.round(Number(s.value) || 0));
    });
  }
  const remainingAfterFixed = Math.max(0, basis - fixedSum);
  const enabledPctSlots = list.filter(
    (s) => s && s.enabled && s.mode !== 'fixed',
  );
  const totalPct = enabledPctSlots.reduce(
    (acc, s) => acc + Math.max(0, Number(s.value) || 0),
    0,
  );

  const pctAutoAmounts: Record<string, number> = {};
  if (enabledPctSlots.length > 0 && remainingAfterFixed > 0) {
    if (Math.abs(totalPct - 100) <= 0.05) {
      let sumFloor = 0;
      const parts = enabledPctSlots.map((s) => {
        const exact =
          (remainingAfterFixed * Math.max(0, Number(s.value) || 0)) / 100;
        const fl = Math.floor(exact);
        sumFloor += fl;
        return { id: s.id, fl, rem: exact - fl };
      });
      let diff = remainingAfterFixed - sumFloor;
      parts
        .slice()
        .sort((a, b) => b.rem - a.rem)
        .forEach((p) => {
          if (diff > 0) {
            p.fl += 1;
            diff -= 1;
          }
        });
      parts.forEach((p) => {
        pctAutoAmounts[p.id] = p.fl;
      });
    } else {
      enabledPctSlots.forEach((s) => {
        pctAutoAmounts[s.id] = Math.round(
          (remainingAfterFixed * Math.max(0, Number(s.value) || 0)) / 100,
        );
      });
    }
  }

  return list.map((s) => {
    const enabled = s ? s.enabled !== false : false;
    const fixedAmt = Math.max(0, Math.round(Number(s && s.value) || 0));
    const autoAmount =
      !enabled || basis <= 0
        ? 0
        : s.mode === 'fixed'
          ? fixedAmt
          : pctAutoAmounts[s.id] || 0;
    const hasOv =
      Object.prototype.hasOwnProperty.call(ov, s.id) &&
      ov[s.id] !== '' &&
      ov[s.id] !== null &&
      ov[s.id] !== undefined;
    const amount = !enabled
      ? 0
      : hasOv
        ? Math.max(0, Math.round(Number(ov[s.id]) || 0))
        : autoAmount;
    return {
      ...s,
      enabled,
      autoAmount,
      amount,
      overridden: hasOv,
    };
  });
}

export function pickDefaultCoverWallet<T extends WalletLike>(
  wallets: T[],
  savedWalletId?: string,
  storeWalletId: string = STORE_WALLET_ID,
): T | null {
  const pool = (wallets || []).filter(
    (w) => w && !w.linkedToStore && w.id !== storeWalletId,
  );
  if (pool.length === 0) return null;
  if (savedWalletId) {
    const exact = pool.find((w) => w.id === savedWalletId);
    if (exact) return exact;
  }
  const op = pool.find((w) =>
    /operasional/.test(String(w.name || '').toLowerCase()),
  );
  if (op) return op;
  const cad = pool.find((w) =>
    /cadangan|darurat|simpanan/.test(String(w.name || '').toLowerCase()),
  );
  if (cad) return cad;
  return pool[0];
}

export interface StoreDelta {
  cash: number;
  digital: number;
}

export interface SaleItemLike {
  qty?: number;
  price?: number;
  hpp?: number;
  _jasaType?: string;
  _nominal?: number;
  _adminKe?: string;
}

export interface SaleTxLike {
  id?: string;
  _date?: string;
  _kind?: string;
  time?: string;
  total?: number;
  metodeBayar?: string;
  items?: SaleItemLike[];
}

export interface KasEntryLike {
  id?: string;
  _date?: string;
  time?: string;
  type?: 'masuk' | 'keluar' | string;
  kategori?: string;
  keterangan?: string;
  supplier?: string;
  jumlah?: number;
  sumber?: string;
  jumlahLaci?: number;
  noDompet?: boolean;
}

export interface DkTxLike {
  id?: string;
  date?: string;
  kind?: string;
  walletId?: string;
  toWalletId?: string | null;
  pocket?: string;
  toPocket?: string | null;
  amount?: number;
  cashAmount?: number;
  digitalAmount?: number;
  adminFee?: number;
  cashDelta?: number;
  digitalDelta?: number;
  category?: string;
  note?: string;
  linkedKasId?: string;
  fromKasir?: boolean;
}

export function computeSaleStoreDelta(tx: SaleTxLike | null | undefined): StoreDelta {
  if (!tx || tx._kind === 'pribadi') return { cash: 0, digital: 0 };
  const metode = tx.metodeBayar || 'tunai';
  if (metode === 'utang') return { cash: 0, digital: 0 };
  const total = Math.round(Number(tx.total) || 0);
  let cash = !metode || metode === 'tunai' ? total : 0;
  let digital = !metode || metode === 'tunai' ? 0 : total;
  const payTunai = !metode || metode === 'tunai';
  for (const item of tx.items || []) {
    const q = Number(item?.qty) || 0;
    if (!q) continue;
    if (item?._jasaType === 'topup') {
      digital -= Math.round((Number(item.hpp) || 0) * q);
    } else if (item?._jasaType === 'tariktunai') {
      const nominal = Math.round((Number(item._nominal) || 0) * q);
      cash -= nominal;
      digital += nominal;
      if (item._adminKe === 'saldo' && payTunai) {
        const adm = Math.round((Number(item.price) || 0) * q);
        cash -= adm;
        digital += adm;
      }
    }
  }
  const cleanZero = (n: number) => (n === 0 ? 0 : n);
  return { cash: cleanZero(cash), digital: cleanZero(digital) };
}

export function computeKasStoreDelta(entry: KasEntryLike | null | undefined): StoreDelta {
  if (!entry || entry.noDompet) return { cash: 0, digital: 0 };
  const j = Math.round(Number(entry.jumlah) || 0);
  if (!j) return { cash: 0, digital: 0 };
  const sign = entry.type === 'masuk' ? 1 : -1;
  const sumber = entry.sumber || 'laci';
  const laciPart =
    sumber === 'laci'
      ? j
      : Math.min(j, Math.max(0, Math.round(Number(entry.jumlahLaci) || 0)));
  const cleanZero = (n: number) => (n === 0 ? 0 : n);
  if (sumber === 'laci') return { cash: cleanZero(sign * j), digital: 0 };
  if (sumber === 'saldo') {
    return { cash: cleanZero(sign * laciPart), digital: cleanZero(sign * (j - laciPart)) };
  }
  return { cash: cleanZero(sign * laciPart), digital: 0 };
}

export function computeDkTxStoreDelta(
  tx: DkTxLike | null | undefined,
  storeWalletId: string = STORE_WALLET_ID,
): StoreDelta {
  if (!tx || tx.fromKasir || tx.linkedKasId) return { cash: 0, digital: 0 };
  if (tx.kind === 'adjust') {
    if (tx.walletId !== storeWalletId) return { cash: 0, digital: 0 };
    return {
      cash: Math.round(Number(tx.cashDelta) || 0),
      digital: Math.round(Number(tx.digitalDelta) || 0),
    };
  }
  if (tx.kind === 'transfer') {
    const amt = Math.max(0, Math.round(Number(tx.amount) || 0));
    const fee = Math.max(0, Math.round(Number(tx.adminFee) || 0));
    const fromP = tx.pocket === 'digital' ? 'digital' : 'cash';
    const toP = tx.toPocket === 'digital' ? 'digital' : 'cash';
    const toW = tx.toWalletId || tx.walletId;
    let cash = 0;
    let digital = 0;
    if (tx.walletId === storeWalletId) {
      if (fromP === 'digital') digital -= amt + fee;
      else cash -= amt + fee;
    }
    if (toW === storeWalletId) {
      if (toP === 'digital') digital += amt;
      else cash += amt;
    }
    return { cash, digital };
  }
  if (tx.walletId !== storeWalletId) return { cash: 0, digital: 0 };
  const mult = tx.kind === 'masuk' ? 1 : -1;
  let cash = 0;
  let digital = 0;
  if (tx.pocket === 'campur') {
    cash = mult * Math.max(0, Math.round(Number(tx.cashAmount) || 0));
    digital = mult * Math.max(0, Math.round(Number(tx.digitalAmount) || 0));
  } else if (tx.pocket === 'digital') {
    digital = mult * Math.max(0, Math.round(Number(tx.amount) || 0));
  } else {
    cash = mult * Math.max(0, Math.round(Number(tx.amount) || 0));
  }
  return { cash, digital };
}

export interface PostDateStoreDeltaResult {
  cash: number;
  digital: number;
  txCount: number;
  kasCount: number;
  dkCount: number;
  dates: string[];
}

export function computePostDateStoreDeltas(params: {
  dateStr: string;
  todayStr?: string;
  txByDate?: Record<string, SaleTxLike[]>;
  kasByDate?: Record<string, KasEntryLike[]>;
  dkTxList?: DkTxLike[];
  storeWalletId?: string;
}): PostDateStoreDeltaResult {
  const {
    dateStr,
    todayStr,
    txByDate = {},
    kasByDate = {},
    dkTxList = [],
    storeWalletId = STORE_WALLET_ID,
  } = params;

  let cash = 0;
  let digital = 0;
  let txCount = 0;
  let kasCount = 0;
  let dkCount = 0;
  const dateSet = new Set<string>();

  const isAfterDate = (d: string | undefined): d is string =>
    Boolean(d && d > dateStr && (!todayStr || d <= todayStr));

  for (const [d, list] of Object.entries(txByDate)) {
    if (!isAfterDate(d)) continue;
    for (const t of list || []) {
      const imp = computeSaleStoreDelta(t);
      if (imp.cash || imp.digital) {
        cash += imp.cash;
        digital += imp.digital;
        txCount += 1;
        dateSet.add(d);
      }
    }
  }

  for (const [d, list] of Object.entries(kasByDate)) {
    if (!isAfterDate(d)) continue;
    for (const k of list || []) {
      const imp = computeKasStoreDelta(k);
      if (imp.cash || imp.digital) {
        cash += imp.cash;
        digital += imp.digital;
        kasCount += 1;
        dateSet.add(d);
      }
    }
  }

  for (const tx of dkTxList || []) {
    if (!tx || !isAfterDate(tx.date)) continue;
    const imp = computeDkTxStoreDelta(tx, storeWalletId);
    if (imp.cash || imp.digital) {
      cash += imp.cash;
      digital += imp.digital;
      dkCount += 1;
      dateSet.add(tx.date);
    }
  }

  return {
    cash,
    digital,
    txCount,
    kasCount,
    dkCount,
    dates: Array.from(dateSet).sort(),
  };
}

export interface ClosingBaselineResult {
  expectedAtDateEndCash: number;
  expectedAtDateEndDigital: number;
  expectedAtDateEndTotal: number;
  realAtDateEndCash: number;
  realAtDateEndDigital: number;
  realAtDateEndTotal: number;
  diffCash: number;
  diffDigital: number;
  diffTotal: number;
  swappedPocket: boolean;
  syncTargetLiveCash: number;
  syncTargetLiveDigital: number;
  afterCloseAtDateEndCash: number;
  afterCloseAtDateEndDigital: number;
  afterCloseLiveCash: number;
  afterCloseLiveDigital: number;
}

export function computeClosingBaseline(params: {
  liveCash: number;
  liveDigital: number;
  postDeltaCash?: number;
  postDeltaDigital?: number;
  realCashInput: number;
  realDigitalInput: number;
  includesPostDateMoney?: boolean;
  cashOut?: number;
  digitalOut?: number;
}): ClosingBaselineResult {
  const liveCash = Math.round(Number(params.liveCash) || 0);
  const liveDigital = Math.round(Number(params.liveDigital) || 0);
  const postCash = Math.round(Number(params.postDeltaCash) || 0);
  const postDig = Math.round(Number(params.postDeltaDigital) || 0);
  const rCashRaw = Math.round(Number(params.realCashInput) || 0);
  const rDigRaw = Math.round(Number(params.realDigitalInput) || 0);
  const cashOut = Math.round(Number(params.cashOut) || 0);
  const digOut = Math.round(Number(params.digitalOut) || 0);

  const expectedAtDateEndCash = liveCash - postCash;
  const expectedAtDateEndDigital = liveDigital - postDig;
  const realAtDateEndCash = params.includesPostDateMoney ? rCashRaw - postCash : rCashRaw;
  const realAtDateEndDigital = params.includesPostDateMoney ? rDigRaw - postDig : rDigRaw;

  const diffCash = realAtDateEndCash - expectedAtDateEndCash;
  const diffDigital = realAtDateEndDigital - expectedAtDateEndDigital;
  const diffTotal = diffCash + diffDigital;

  const syncTargetLiveCash = realAtDateEndCash + postCash;
  const syncTargetLiveDigital = realAtDateEndDigital + postDig;

  const afterCloseAtDateEndCash = realAtDateEndCash - cashOut;
  const afterCloseAtDateEndDigital = realAtDateEndDigital - digOut;

  return {
    expectedAtDateEndCash,
    expectedAtDateEndDigital,
    expectedAtDateEndTotal: expectedAtDateEndCash + expectedAtDateEndDigital,
    realAtDateEndCash,
    realAtDateEndDigital,
    realAtDateEndTotal: realAtDateEndCash + realAtDateEndDigital,
    diffCash,
    diffDigital,
    diffTotal,
    swappedPocket: diffTotal === 0 && (diffCash !== 0 || diffDigital !== 0),
    syncTargetLiveCash,
    syncTargetLiveDigital,
    afterCloseAtDateEndCash,
    afterCloseAtDateEndDigital,
    afterCloseLiveCash: afterCloseAtDateEndCash + postCash,
    afterCloseLiveDigital: afterCloseAtDateEndDigital + postDig,
  };
}

export interface DayMovementRow {
  label: string;
  detail: string;
  cashDelta: number;
  digitalDelta: number;
  source: 'penjualan' | 'kas' | 'keuangan';
}

export interface DayMovementsSummary {
  cashIn: number;
  cashOut: number;
  netCash: number;
  digitalIn: number;
  digitalOut: number;
  netDigital: number;
  rows: DayMovementRow[];
}

export function computeTutupBukuDayMovements(params: {
  txList?: SaleTxLike[];
  kasEntries?: KasEntryLike[];
  dkTxList?: DkTxLike[];
  dateStr: string;
  storeWalletId?: string;
}): DayMovementsSummary {
  const {
    txList = [],
    kasEntries = [],
    dkTxList = [],
    dateStr,
    storeWalletId = STORE_WALLET_ID,
  } = params;

  const rows: DayMovementRow[] = [];
  let cashSalesTotal = 0;
  let cashSalesCount = 0;
  let nonCashSalesTotal = 0;
  let nonCashSalesCount = 0;
  let jasaCashNet = 0;
  let jasaDigNet = 0;
  let jasaCount = 0;

  for (const t of txList || []) {
    if (!t || t._kind === 'pribadi') continue;
    const d = t._date || (t.time ? String(t.time).slice(0, 10) : dateStr);
    if (d !== dateStr) continue;
    const m = t.metodeBayar || 'tunai';
    if (m === 'utang') continue;
    const tot = Math.round(Number(t.total) || 0);
    if (!m || m === 'tunai') {
      cashSalesTotal += tot;
      cashSalesCount += 1;
    } else {
      nonCashSalesTotal += tot;
      nonCashSalesCount += 1;
    }
    const payTunai = !m || m === 'tunai';
    for (const item of t.items || []) {
      const q = Number(item?.qty) || 0;
      if (!q) continue;
      if (item?._jasaType === 'topup') {
        jasaDigNet -= Math.round((Number(item.hpp) || 0) * q);
        jasaCount += 1;
      } else if (item?._jasaType === 'tariktunai') {
        const nom = Math.round((Number(item._nominal) || 0) * q);
        jasaCashNet -= nom;
        jasaDigNet += nom;
        if (item._adminKe === 'saldo' && payTunai) {
          const adm = Math.round((Number(item.price) || 0) * q);
          jasaCashNet -= adm;
          jasaDigNet += adm;
        }
        jasaCount += 1;
      }
    }
  }

  if (cashSalesTotal !== 0) {
    rows.push({
      label: `Penjualan Tunai (${cashSalesCount} struk)`,
      detail: 'Masuk ke Laci Tunai',
      cashDelta: cashSalesTotal,
      digitalDelta: 0,
      source: 'penjualan',
    });
  }
  if (nonCashSalesTotal !== 0) {
    rows.push({
      label: `Penjualan QRIS / Transfer (${nonCashSalesCount} struk)`,
      detail: 'Masuk ke Saldo Digital',
      cashDelta: 0,
      digitalDelta: nonCashSalesTotal,
      source: 'penjualan',
    });
  }
  if (jasaCashNet !== 0 || jasaDigNet !== 0) {
    rows.push({
      label: `Mutasi Top-Up & Tarik Tunai Kasir (${jasaCount} pos)`,
      detail: 'Perputaran saldo / uang tarik tunai',
      cashDelta: jasaCashNet,
      digitalDelta: jasaDigNet,
      source: 'penjualan',
    });
  }

  for (const e of kasEntries || []) {
    if (!e || e.noDompet) continue;
    const d = e._date || (e.time ? String(e.time).slice(0, 10) : dateStr);
    if (d !== dateStr) continue;
    const imp = computeKasStoreDelta(e);
    if (!imp.cash && !imp.digital) continue;
    const sumberLbl =
      e.sumber === 'saldo'
        ? 'Saldo Digital'
        : e.sumber === 'modal'
          ? 'Modal Kulakan (sisa Laci)'
          : e.sumber === 'cadangan'
            ? 'Cadangan (sisa Laci)'
            : 'Laci Tunai';
    rows.push({
      label: e.kategori || (e.type === 'masuk' ? 'Kas Masuk' : 'Kas Keluar'),
      detail: [e.keterangan || e.supplier || '', sumberLbl].filter(Boolean).join(' · '),
      cashDelta: imp.cash,
      digitalDelta: imp.digital,
      source: 'kas',
    });
  }

  for (const tx of dkTxList || []) {
    if (!tx || tx.date !== dateStr || tx.fromKasir || tx.linkedKasId) continue;
    const imp = computeDkTxStoreDelta(tx, storeWalletId);
    if (!imp.cash && !imp.digital) continue;
    rows.push({
      label: tx.category || 'Transaksi Keuangan',
      detail: tx.note || (tx.kind === 'transfer' ? 'Transfer dompet' : 'Catat langsung di Keuangan'),
      cashDelta: imp.cash,
      digitalDelta: imp.digital,
      source: 'keuangan',
    });
  }

  let cashIn = 0;
  let cashOut = 0;
  let digitalIn = 0;
  let digitalOut = 0;
  for (const r of rows) {
    if (r.cashDelta > 0) cashIn += r.cashDelta;
    else if (r.cashDelta < 0) cashOut += Math.abs(r.cashDelta);
    if (r.digitalDelta > 0) digitalIn += r.digitalDelta;
    else if (r.digitalDelta < 0) digitalOut += Math.abs(r.digitalDelta);
  }

  return {
    cashIn,
    cashOut,
    netCash: cashIn - cashOut,
    digitalIn,
    digitalOut,
    netDigital: digitalIn - digitalOut,
    rows,
  };
}

