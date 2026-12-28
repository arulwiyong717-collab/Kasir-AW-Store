import test from "node:test";
import assert from "node:assert/strict";
import { sortWalletsLikeDompetSaya, partitionWalletsForPicker } from "./walletOrder.ts";

test("sortWalletsLikeDompetSaya places included wallets before excluded wallets preserving within-group order", () => {
  const raw = [
    { id: "kas", name: "Kas AW Store", order: 0, includeInTotal: true, total: 4749644 },
    { id: "mtuq", name: "Kas MTUQ", order: 1, includeInTotal: false, total: 128000 },
    { id: "abi", name: "Abi", order: 2, includeInTotal: false, total: 295000 },
    { id: "profit", name: "Profit AW Store", order: 5, includeInTotal: true, total: 210553 },
    { id: "ops", name: "Dompet Operasional", order: 6, includeInTotal: true, total: 0 },
    { id: "qurban", name: "Tabungan Qurban Sapi 2027", order: 8, includeInTotal: false, total: 2000000 },
  ];

  const sorted = sortWalletsLikeDompetSaya(raw);
  assert.deepEqual(
    sorted.map((w) => w.id),
    ["kas", "profit", "ops", "mtuq", "abi", "qurban"]
  );
});

test("partitionWalletsForPicker computes matching subtotals for both groups", () => {
  const raw = [
    { id: "kas", name: "Kas AW Store", order: 0, includeInTotal: true, total: 4749644 },
    { id: "mtuq", name: "Kas MTUQ", order: 1, includeInTotal: false, total: 128000 },
    { id: "profit", name: "Profit AW Store", order: 5, includeInTotal: true, total: 210553 },
    { id: "ops", name: "Dompet Operasional", order: 6, includeInTotal: true, total: 0 },
    { id: "abi", name: "Abi", order: 2, includeInTotal: false, total: 295000 },
  ];

  const groups = partitionWalletsForPicker(raw);
  assert.equal(groups.included.length, 3);
  assert.equal(groups.excluded.length, 2);
  assert.equal(groups.includedTotal, 4960197);
  assert.equal(groups.excludedTotal, 423000);
});
