import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE128_PATTERNS,
  encodeCode128B,
  generateInternalBarcode,
  expandLabelQueue,
} from './barcodeLabel';

test('CODE128_PATTERNS contains 107 valid patterns', () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  for (let i = 0; i < 106; i++) {
    const sum = CODE128_PATTERNS[i].split('').reduce((s, d) => s + Number(d), 0);
    assert.equal(sum, 11, `pattern ${i} must sum to 11 modules`);
  }
  const stopSum = CODE128_PATTERNS[106].split('').reduce((s, d) => s + Number(d), 0);
  assert.equal(stopSum, 13, 'stop pattern must sum to 13 modules');
});

test('encodeCode128B computes exact checksum and module count', () => {
  const res = encodeCode128B('AW01001');
  assert.equal(res.text, 'AW01001');
  // Start B (104) + 7 chars + checksum + stop (106) = 10 codes => 9*11 + 13 = 112 modules
  assert.equal(res.codes.length, 10);
  assert.equal(res.totalModules, 112);
  assert.equal(res.codes[0], 104);
  assert.equal(res.codes[res.codes.length - 1], 106);
  // Checksum verification
  let sum = 104;
  for (let i = 0; i < 7; i++) sum += ('AW01001'.charCodeAt(i) - 32) * (i + 1);
  assert.equal(res.checksum, sum % 103);
  assert.ok(res.bars.length > 20);
});

test('encodeCode128B handles empty/non-ASCII input safely', () => {
  const empty = encodeCode128B('   ');
  assert.equal(empty.totalModules, 0);
  assert.equal(empty.bars.length, 0);
  const cleaned = encodeCode128B('AB\nCD™');
  assert.equal(cleaned.text, 'ABCD');
});

test('generateInternalBarcode skips existing codes and increments cleanly', () => {
  const existing = ['AW01001', 'AW01005', '8991002101012'];
  assert.equal(generateInternalBarcode(existing), 'AW01006');
  assert.equal(generateInternalBarcode([]), 'AW01001');
});

test('expandLabelQueue duplicates items by copy count and clamps', () => {
  const expanded = expandLabelQueue([
    { id: 'p1', name: 'Kabel Data', price: 15000, barcode: 'AW01001', qty: 3 },
    { id: 'p2', name: 'Case HP', price: 25000, barcode: 'AW01002', qty: 0 },
  ]);
  assert.equal(expanded.length, 3);
  assert.equal(expanded[0].id, 'p1');
});
