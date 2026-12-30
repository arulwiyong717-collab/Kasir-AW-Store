import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeClosingBaseline,
  computeKasStoreDelta,
  computePostDateStoreDeltas,
  computeSaleStoreDelta,
  computeTutupBukuAllocations,
  computeTutupBukuDayMovements,
  pickDefaultCoverWallet,
  type TutupBukuSlot,
} from './tutupBuku';

const SLOTS: TutupBukuSlot[] = [
  {
    id: 'fixed-op',
    label: 'Listrik Harian',
    mode: 'fixed',
    value: 50000,
    sourcePocket: 'cash',
    destPocket: 'cash',
    enabled: true,
  },
  {
    id: 'operasional',
    label: 'Dompet Operasional',
    mode: 'pct',
    value: 30,
    sourcePocket: 'cash',
    destPocket: 'cash',
    enabled: true,
  },
  {
    id: 'profit',
    label: 'Dompet Profit',
    mode: 'pct',
    value: 70,
    sourcePocket: 'digital',
    destPocket: 'digital',
    enabled: true,
  },
];

test('locks ALL slots including fixed to 0 when profit is zero or negative', () => {
  const neg = computeTutupBukuAllocations(-50000, SLOTS);
  assert.equal(neg[0].autoAmount, 0);
  assert.equal(neg[0].amount, 0);
  assert.equal(neg[1].amount, 0);
  assert.equal(neg[2].amount, 0);

  const zero = computeTutupBukuAllocations(0, SLOTS);
  assert.equal(zero[0].amount, 0);
  assert.equal(zero[1].amount, 0);
  assert.equal(zero[2].amount, 0);
});

test('splits remaining profit after fixed slot on positive profit days', () => {
  const pos = computeTutupBukuAllocations(250000, SLOTS);
  assert.equal(pos[0].amount, 50000);
  assert.equal(pos[1].amount, 60000);
  assert.equal(pos[2].amount, 140000);
});

test('respects explicit manual override even on zero/loss day', () => {
  const res = computeTutupBukuAllocations(-10000, SLOTS, {
    operasional: 25000,
  });
  assert.equal(res[1].autoAmount, 0);
  assert.equal(res[1].amount, 25000);
  assert.equal(res[1].overridden, true);
});

test('pickDefaultCoverWallet prefers saved wallet, then Operasional, then Cadangan', () => {
  const wallets = [
    { id: 'store-aw', name: 'Kas AW Store', linkedToStore: true },
    { id: 'w-pribadi', name: 'Dompet Pribadi' },
    { id: 'w-cad', name: 'Dana Cadangan Toko' },
    { id: 'w-op', name: 'Dompet Operasional' },
  ];

  assert.equal(pickDefaultCoverWallet(wallets, 'w-pribadi')?.id, 'w-pribadi');
  assert.equal(pickDefaultCoverWallet(wallets, 'deleted-id')?.id, 'w-op');
  assert.equal(
    pickDefaultCoverWallet(
      wallets.filter((w) => w.id !== 'w-op'),
      '',
    )?.id,
    'w-cad',
  );
  assert.equal(
    pickDefaultCoverWallet([wallets[0]], ''),
    null,
  );
});

test('computeSaleStoreDelta & computeKasStoreDelta handle cash, QRIS, topup, tariktunai, and modal/jumlahLaci accurately', () => {
  assert.deepEqual(computeSaleStoreDelta({ total: 25000, metodeBayar: 'tunai' }), {
    cash: 25000,
    digital: 0,
  });
  assert.deepEqual(computeSaleStoreDelta({ total: 40000, metodeBayar: 'qris' }), {
    cash: 0,
    digital: 40000,
  });
  assert.deepEqual(computeSaleStoreDelta({ total: 40000, metodeBayar: 'utang' }), {
    cash: 0,
    digital: 0,
  });
  // Tarik tunai 100.000 + admin 3.000 (admin ke saldo, dibayar tunai/potong)
  assert.deepEqual(
    computeSaleStoreDelta({
      total: 3000,
      metodeBayar: 'tunai',
      items: [{ qty: 1, price: 3000, hpp: 0, _jasaType: 'tariktunai', _nominal: 100000, _adminKe: 'saldo' }],
    }),
    { cash: -100000, digital: 103000 },
  );
  // Top-up DANA 50.000 modal saldo, jual 52.000 tunai
  assert.deepEqual(
    computeSaleStoreDelta({
      total: 52000,
      metodeBayar: 'tunai',
      items: [{ qty: 1, price: 52000, hpp: 50000, _jasaType: 'topup' }],
    }),
    { cash: 52000, digital: -50000 },
  );

  // Kas keluar dari modal: jika penuh dari modal, laci = 0; jika sebagian dari laci (jumlahLaci), hanya sejumlahLaci yang kena laci
  assert.deepEqual(
    computeKasStoreDelta({ type: 'keluar', jumlah: 150000, sumber: 'modal', jumlahLaci: 0 }),
    { cash: 0, digital: 0 },
  );
  assert.deepEqual(
    computeKasStoreDelta({ type: 'keluar', jumlah: 150000, sumber: 'modal', jumlahLaci: 45000 }),
    { cash: -45000, digital: 0 },
  );
  assert.deepEqual(
    computeKasStoreDelta({ type: 'keluar', jumlah: 100000, sumber: 'saldo' }),
    { cash: 0, digital: -100000 },
  );
});

test('next-morning close isolates post-date activity from diff and preserves it in live balance', () => {
  // End of 2026-12-29: Laci 1.500.000, Saldo 3.000.000.
  // Morning 2026-12-30 before closing yesterday:
  //   - Tunai sale +55.000
  //   - QRIS sale +25.000
  //   - Belanja plastik keluar laci -10.000
  //   - Shopee restock dari modal (jumlahLaci: 0) -> 0 impact to Kas AW Store
  //   - Manual transfer +100.000 ke laci toko di Keuangan
  //   - Mirrored kas entry fromKasir:true must NOT double count
  const postDelta = computePostDateStoreDeltas({
    dateStr: '2026-12-29',
    todayStr: '2026-12-30',
    txByDate: {
      '2026-12-29': [{ total: 999999, metodeBayar: 'tunai' }],
      '2026-12-30': [
        { total: 55000, metodeBayar: 'tunai' },
        { total: 25000, metodeBayar: 'qris' },
      ],
    },
    kasByDate: {
      '2026-12-30': [
        { type: 'keluar', jumlah: 10000, sumber: 'laci' },
        { type: 'keluar', jumlah: 200000, sumber: 'modal', jumlahLaci: 0 },
      ],
    },
    dkTxList: [
      { id: 'kas-1', date: '2026-12-30', kind: 'keluar', walletId: 'store-aw', pocket: 'cash', amount: 10000, fromKasir: true, linkedKasId: '1' },
      { id: 'tx-2', date: '2026-12-30', kind: 'masuk', walletId: 'store-aw', pocket: 'cash', amount: 100000 },
    ],
  });

  // Morning 2026-12-30 delta: Cash = +55.000 - 10.000 + 100.000 = +145.000; Digital = +25.000
  assert.deepEqual(
    { cash: postDelta.cash, digital: postDelta.digital, dates: postDelta.dates },
    { cash: 145000, digital: 25000, dates: ['2026-12-30'] },
  );

  // Live store wallet right now = (1.500.000 + 145.000, 3.000.000 + 25.000) = (1.645.000, 3.025.000)
  // User counts last night's 29 Des money: Laci 1.490.000 (kurang 10.000), Saldo 3.000.000 (pas), & divides 40.000 cash profit
  const baseline = computeClosingBaseline({
    liveCash: 1645000,
    liveDigital: 3025000,
    postDeltaCash: postDelta.cash,
    postDeltaDigital: postDelta.digital,
    realCashInput: 1490000,
    realDigitalInput: 3000000,
    includesPostDateMoney: false,
    cashOut: 40000,
    digitalOut: 0,
  });

  assert.equal(baseline.expectedAtDateEndCash, 1500000);
  assert.equal(baseline.expectedAtDateEndDigital, 3000000);
  assert.equal(baseline.diffCash, -10000);
  assert.equal(baseline.diffDigital, 0);
  assert.equal(baseline.diffTotal, -10000);
  assert.equal(baseline.afterCloseAtDateEndCash, 1450000);
  assert.equal(baseline.afterCloseLiveCash, 1595000); // 1.450.000 + 145.000 morning activity!
  assert.equal(baseline.afterCloseLiveDigital, 3025000); // 3.000.000 + 25.000 morning activity!

  // Same scenario when owner counted the live drawer INCLUDING morning money (1.635.000, 3.025.000)
  const liveCounted = computeClosingBaseline({
    liveCash: 1645000,
    liveDigital: 3025000,
    postDeltaCash: postDelta.cash,
    postDeltaDigital: postDelta.digital,
    realCashInput: 1635000,
    realDigitalInput: 3025000,
    includesPostDateMoney: true,
    cashOut: 40000,
    digitalOut: 0,
  });
  assert.equal(liveCounted.realAtDateEndCash, 1490000);
  assert.equal(liveCounted.diffCash, -10000);
  assert.equal(liveCounted.afterCloseLiveCash, 1595000);
});

test('computeTutupBukuDayMovements produces traceable cash and digital movement audit', () => {
  const mv = computeTutupBukuDayMovements({
    dateStr: '2026-12-29',
    txList: [
      { _date: '2026-12-29', total: 100000, metodeBayar: 'tunai' },
      { _date: '2026-12-29', total: 50000, metodeBayar: 'qris' },
      { _date: '2026-12-29', total: 3000, metodeBayar: 'tunai', items: [{ qty: 1, price: 3000, hpp: 0, _jasaType: 'tariktunai', _nominal: 80000, _adminKe: 'tunai' }] },
    ],
    kasEntries: [
      { _date: '2026-12-29', type: 'keluar', kategori: 'Belanja Produk (Stok)', supplier: 'Shopee', jumlah: 70000, sumber: 'saldo' },
      { _date: '2026-12-29', type: 'keluar', kategori: 'Operasional', keterangan: 'Plastik', jumlah: 15000, sumber: 'laci' },
    ],
    dkTxList: [
      { date: '2026-12-29', kind: 'transfer', walletId: 'store-aw', toWalletId: 'w-profit', pocket: 'cash', toPocket: 'cash', amount: 20000, category: 'Bagi Profit Tutup Buku' },
    ],
  });

  // Cash: +103.000 sales - 80.000 tarik - 15.000 op - 20.000 profit = -12.000
  assert.equal(mv.cashIn, 103000);
  assert.equal(mv.cashOut, 115000);
  assert.equal(mv.netCash, -12000);
  // Digital: +50.000 qris + 80.000 tarik - 70.000 shopee = +60.000
  assert.equal(mv.digitalIn, 130000);
  assert.equal(mv.digitalOut, 70000);
  assert.equal(mv.netDigital, 60000);
  assert.equal(mv.rows.length, 6);
});

