import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTutupBukuAllocations,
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
