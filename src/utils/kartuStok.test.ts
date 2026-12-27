import test from 'node:test';
import assert from 'node:assert/strict';
import { groupPurchaseHistory, buildKartuStokLedger } from './kartuStok';

const sampleProducts = [
  { id: 'p1', name: 'Indomie Goreng', category: 'Makanan', stock: 10 },
  { id: 'p2', name: 'Kabel Type-C', category: 'Aksesoris', stock: 5 },
  { id: 'p3', name: 'Charger 20W', category: 'Aksesoris', stock: 3 },
];

const samplePurchases = [
  {
    id: 'r1',
    waktu: '2026-12-20T09:10:00.000Z',
    produkId: 'p2',
    produkNama: 'Kabel Type-C',
    supplierNama: 'Toko Grosir Jaya',
    qty: 10,
    hpp: 12000,
    totalBiaya: 120000,
    noNota: 'INV-01',
  },
  {
    id: 'r2',
    waktu: '2026-12-20T09:10:30.000Z',
    produkId: 'p3',
    produkNama: 'Charger 20W',
    supplierNama: 'Toko Grosir Jaya',
    qty: 5,
    hpp: 30000,
    totalBiaya: 150000,
    noNota: 'INV-01',
  },
  {
    id: 'r3',
    waktu: '2026-12-21T14:00:00.000Z',
    produkId: 'p1',
    produkNama: 'Indomie Goreng',
    supplierNama: 'Agen Sembako Maju',
    qty: 40,
    hpp: 2800,
    totalBiaya: 112000,
  },
];

test('groupPurchaseHistory groups cleanly by supplier and nests nota', () => {
  const groups = groupPurchaseHistory(samplePurchases, sampleProducts, 'supplier');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, 'Agen Sembako Maju');
  assert.equal(groups[0].totalBiaya, 112000);
  assert.equal(groups[1].label, 'Toko Grosir Jaya');
  assert.equal(groups[1].totalBiaya, 270000);
  assert.equal(groups[1].itemCount, 2);
  assert.equal(groups[1].notaCount, 1);
  assert.equal(groups[1].notas[0].noNota, 'INV-01');
  assert.equal(groups[1].notas[0].items.length, 2);
});

test('groupPurchaseHistory groups cleanly by kategori', () => {
  const groups = groupPurchaseHistory(samplePurchases, sampleProducts, 'kategori');
  assert.equal(groups.length, 2);
  const aks = groups.find((g) => g.label === 'Aksesoris');
  assert.ok(aks);
  assert.equal(aks.itemCount, 2);
  assert.equal(aks.totalBiaya, 270000);
});

test('buildKartuStokLedger calculates running balances backwards from current stock', () => {
  const ledger = buildKartuStokLedger('p1', 12, [
    { id: 'e1', waktu: '2026-12-20T08:00:00.000Z', produkId: 'p1', jenis: 'masuk', delta: 20, sumber: 'Belanja Stok' },
    { id: 'e2', waktu: '2026-12-20T12:00:00.000Z', produkId: 'p1', jenis: 'keluar', delta: -5, sumber: 'Penjualan' },
    { id: 'e3', waktu: '2026-12-21T09:00:00.000Z', produkId: 'p1', jenis: 'opname', delta: -3, sumber: 'Stok Opname' },
    { id: 'e4', waktu: '2026-12-21T10:00:00.000Z', produkId: 'p2', jenis: 'keluar', delta: -2, sumber: 'Penjualan' },
  ]);
  assert.equal(ledger.rows.length, 3);
  assert.equal(ledger.totalMasuk, 20);
  assert.equal(ledger.totalKeluar, 8);
  assert.equal(ledger.saldoAwalPerkiraan, 0);
  assert.equal(ledger.saldoAkhir, 12);
  // Newest first
  assert.equal(ledger.rows[0].id, 'e3');
  assert.equal(ledger.rows[0].saldoSebelum, 15);
  assert.equal(ledger.rows[0].saldoSetelah, 12);
  assert.equal(ledger.rows[1].id, 'e2');
  assert.equal(ledger.rows[1].saldoSebelum, 20);
  assert.equal(ledger.rows[1].saldoSetelah, 15);
  assert.equal(ledger.rows[2].id, 'e1');
  assert.equal(ledger.rows[2].saldoSebelum, 0);
  assert.equal(ledger.rows[2].saldoSetelah, 20);
});
