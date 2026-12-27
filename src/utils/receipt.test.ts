import test from 'node:test';
import assert from 'node:assert/strict';
import {
  wrapThermalText,
  formatTwoCol,
  receiptNotaNumber,
  buildThermalReceiptSections,
} from './receipt';

test('wrapThermalText wraps long store address within 32 columns', () => {
  const lines = wrapThermalText('Jl. Merdeka Raya No. 123 Kelurahan Sukamaju Barat', 32);
  assert.ok(lines.length >= 2);
  for (const l of lines) {
    assert.ok(l.length <= 32, `line exceeds 32 chars: "${l}"`);
  }
});

test('formatTwoCol keeps exact width without overflowing', () => {
  const line = formatTwoCol('TOTAL', 'Rp125.000', 32);
  assert.equal(line.length, 32);
  assert.ok(line.startsWith('TOTAL'));
  assert.ok(line.endsWith('Rp125.000'));
});

test('receiptNotaNumber builds deterministic compact ID', () => {
  const no = receiptNotaNumber({
    id: 'abc9912xz',
    time: '2026-12-27T10:15:00.000Z',
    items: [],
    total: 0,
  });
  assert.match(no, /^AW-\d{4}-\d{4}-12XZ$/);
});

test('buildThermalReceiptSections includes store info, diskon, metode, bayar, kembali, and footer', () => {
  const sec = buildThermalReceiptSections(
    {
      id: 'tx1234',
      time: '2026-12-27T10:15:00.000Z',
      kasir: 'Budi',
      items: [{ name: 'Kabel Data Fast Charge 2m', qty: 2, price: 25000 }],
      subtotal: 50000,
      discountAmount: 5000,
      total: 45000,
      metodeBayar: 'tunai',
      cash: 50000,
      change: 5000,
    },
    {
      namaToko: 'AW Store',
      alamatToko: 'Jl. Melati No. 12',
      telpToko: '0812-3456-7890',
      catatanStruk: 'Barang yang sudah dibeli tidak dapat ditukar.',
    },
    'Tunai',
    32,
  );
  assert.equal(sec.header[0], 'AW STORE');
  assert.ok(sec.header.some((l) => l.includes('Jl. Melati')));
  assert.ok(sec.header.some((l) => l.includes('0812-3456-7890')));
  assert.ok(sec.meta.some((l) => l.includes('Budi')));
  assert.ok(sec.totals.some((l) => l.includes('Subtotal') && l.includes('Rp50.000')));
  assert.ok(sec.totals.some((l) => l.includes('Diskon') && l.includes('-Rp5.000')));
  assert.ok(sec.totals.some((l) => l.includes('TOTAL') && l.includes('Rp45.000')));
  assert.ok(sec.totals.some((l) => l.includes('Kembali') && l.includes('Rp5.000')));
  assert.ok(sec.footer.join(' ').includes('tidak dapat ditukar'));
  for (const group of [sec.header, sec.meta, sec.items, sec.totals, sec.footer]) {
    for (const l of group) assert.ok(l.length <= 32, `overflow: "${l}"`);
  }
});
