import test from "node:test";
import assert from "node:assert/strict";
import {
  compactCatalogForAi,
  normalizeAiScanDetections,
  normalizeUnmatchedItems,
} from "./aiScan";

test("compactCatalogForAi keeps physical products and excludes saldo/tarik tunai items", () => {
  const list = [
    { id: "p1", name: "Aqua Botol", category: "MINUMAN", price: 3000 },
    { id: "s1", name: "Top Up Dana", jenisSaldo: "topup", price: 10000 },
    { id: "s2", name: "Tarik Tunai", isTarikTunai: true, price: 50000 },
    { id: "p2", name: "Indomie Goreng", price: 3500 },
  ];
  const compact = compactCatalogForAi(list);
  assert.deepEqual(compact, [
    { id: "p1", name: "Aqua Botol", category: "MINUMAN", price: 3000 },
    { id: "p2", name: "Indomie Goreng", price: 3500 },
  ]);
});

test("normalizeAiScanDetections validates against catalog, merges duplicates, clamps qty, and unchecks low confidence", () => {
  const products = [
    { id: "p1", name: "Aqua Botol", category: "MINUMAN", price: 3000 },
    { id: "p2", name: "Beng Beng", category: "SNACK", price: 2500 },
    { id: "p3", name: "Aice Choco", category: "ES CREAM", price: 2000 },
  ];
  const result = normalizeAiScanDetections(
    [
      { productId: "p1", qty: 2, confidence: "tinggi" },
      { name: "aqua botol", qty: 1, confidence: "sedang" },
      { productId: "p2", qty: 150, confidence: "sedang" },
      { productId: "p3", qty: 1, confidence: "rendah", note: "Mirip varian lain" },
      { productId: "fake-id", name: "Barang Ga Ada", qty: 3, confidence: "tinggi" },
    ],
    products
  );
  assert.equal(result.length, 3);
  assert.deepEqual(result[0], {
    productId: "p1",
    name: "Aqua Botol",
    price: 3000,
    category: "MINUMAN",
    qty: 3,
    confidence: "sedang",
    note: "",
    checked: true,
  });
  assert.equal(result[1].qty, 99);
  assert.equal(result[1].checked, true);
  assert.equal(result[2].confidence, "rendah");
  assert.equal(result[2].checked, false);
  assert.equal(result[2].note, "Mirip varian lain");
});

test("normalizeUnmatchedItems filters blank labels and clamps qty", () => {
  const out = normalizeUnmatchedItems([
    { label: "Snack tanpa label", qty: 2 },
    { label: "   ", qty: 1 },
    { label: "Botol hijau", qty: 0 },
  ]);
  assert.deepEqual(out, [
    { label: "Snack tanpa label", qty: 2 },
    { label: "Botol hijau", qty: 1 },
  ]);
});
