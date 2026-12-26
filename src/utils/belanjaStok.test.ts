import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hitungBarisBelanja,
  konversiHargaSatuan,
  ubahJumlahStep,
  updateCartItemPatch,
  terapkanBelanjaKeProduk,
  type BelanjaCartItem,
} from './belanjaStok';

test('hitungBarisBelanja computes qtyPcs, hppBaru, subtotal, and margin', () => {
  const calc = hitungBarisBelanja({
    isi: 40,
    jumlahBeli: 2,
    hargaBeliSatuan: 120000,
    hargaJualBaru: 3500,
  });
  assert.equal(calc.qtyPcs, 80);
  assert.equal(calc.hppBaru, 3000);
  assert.equal(calc.subtotal, 240000);
  assert.equal(calc.margin, 17);
});

test('hitungBarisBelanja handles negative margin and missing selling price', () => {
  const loss = hitungBarisBelanja({
    isi: 1,
    jumlahBeli: 3,
    hargaBeliSatuan: 10000,
    hargaJualBaru: 9000,
  });
  assert.equal(loss.margin, -10);

  const noPrice = hitungBarisBelanja({
    isi: 10,
    jumlahBeli: 1,
    hargaBeliSatuan: 50000,
    hargaJualBaru: '',
  });
  assert.equal(noPrice.hppBaru, 5000);
  assert.equal(noPrice.margin, null);
});

test('konversiHargaSatuan converts between Dus and Pcs and falls back to product HPP', () => {
  assert.equal(
    konversiHargaSatuan({
      hargaLama: 120000,
      isiLama: 40,
      isiBaru: 1,
      hppProduk: 2800,
    }),
    3000,
  );
  assert.equal(
    konversiHargaSatuan({
      hargaLama: 0,
      isiLama: 1,
      isiBaru: 40,
      hppProduk: 2800,
    }),
    112000,
  );
});

test('ubahJumlahStep clamps at minimum 1 and increments cleanly', () => {
  assert.equal(ubahJumlahStep(1, -1), 1);
  assert.equal(ubahJumlahStep(2, -1), 1);
  assert.equal(ubahJumlahStep(2, 5), 7);
  assert.equal(ubahJumlahStep('', 1), 1);
});

test('updateCartItemPatch recalculates derived fields when editing inline', () => {
  const base: BelanjaCartItem = {
    tempId: 't1',
    productId: 'p1',
    produkNama: 'Indomie Goreng',
    satuanId: 'dus',
    satuanNama: 'Dus',
    isi: 40,
    jumlahBeli: 2,
    hargaBeliSatuan: 112000,
    hargaJualBaru: 3500,
    qtyPcs: 80,
    hppBaru: 2800,
    subtotal: 224000,
  };

  const stepped = updateCartItemPatch(base, { jumlahBeli: 3 });
  assert.equal(stepped.qtyPcs, 120);
  assert.equal(stepped.subtotal, 336000);
  assert.equal(stepped.hppBaru, 2800);

  const unitChanged = updateCartItemPatch(stepped, {
    satuanId: '',
    satuanNama: 'Pcs',
    isi: 1,
    hargaBeliSatuan: 2900,
    jumlahBeli: 10,
    hargaJualBaru: null,
  });
  assert.equal(unitChanged.qtyPcs, 10);
  assert.equal(unitChanged.hppBaru, 2900);
  assert.equal(unitChanged.subtotal, 29000);
  assert.equal(unitChanged.hargaJualBaru, null);
});

test('terapkanBelanjaKeProduk sums duplicate product rows safely', () => {
  const products = [
    { id: 'p1', name: 'Indomie', stock: 10, hpp: 2800, price: 3500 },
    { id: 'p2', name: 'Galon', stock: 3, hpp: 15000, price: 20000 },
  ];
  const items: BelanjaCartItem[] = [
    {
      tempId: '1',
      productId: 'p1',
      produkNama: 'Indomie',
      satuanNama: 'Dus',
      isi: 40,
      jumlahBeli: 1,
      hargaBeliSatuan: 112000,
      hargaJualBaru: 3500,
      qtyPcs: 40,
      hppBaru: 2800,
      subtotal: 112000,
    },
    {
      tempId: '2',
      productId: 'p1',
      produkNama: 'Indomie',
      satuanNama: 'Pcs',
      isi: 1,
      jumlahBeli: 5,
      hargaBeliSatuan: 3000,
      hargaJualBaru: 4000,
      qtyPcs: 5,
      hppBaru: 3000,
      subtotal: 15000,
    },
  ];
  const updated = terapkanBelanjaKeProduk(products, items);
  assert.equal(updated[0].stock, 55);
  assert.equal(updated[0].hpp, 3000);
  assert.equal(updated[0].price, 4000);
  assert.equal(updated[1].stock, 3);
});
