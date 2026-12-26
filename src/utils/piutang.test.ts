import test from "node:test";
import assert from "node:assert/strict";
import {
  groupPiutangList,
  computePiutangFifoPlan,
  normalizePiutangPaymentMethod,
} from "./piutang";

test("groupPiutangList groups by customerId/name, sorts overdue first, and filters unpaid", () => {
  const customers = [
    { id: "c1", nama: "Budi", noHp: "0812", jatuhTempo: "2026-12-20" },
    { id: "c2", nama: "Siti", noHp: "0813", jatuhTempo: "2026-12-28" },
  ];
  const entries = [
    { id: "e1", time: "2026-12-01T10:00:00Z", name: "Budi", total: 50000, paid: false, customerId: "c1", pembayaran: [{ jumlah: 20000, tanggal: "2026-12-02T10:00:00Z" }] },
    { id: "e2", time: "2026-12-05T10:00:00Z", name: "Budi Lama", total: 25000, paid: false, customerId: "c1" },
    { id: "e3", time: "2026-12-03T10:00:00Z", name: "Siti", total: 100000, paid: false, customerId: "c2" },
    { id: "e4", time: "2026-12-04T10:00:00Z", name: "Andi", total: 40000, paid: true },
  ];
  const res = groupPiutangList(entries, customers, "2026-12-26", "2026-12-29");
  assert.equal(res.groups.length, 3);
  assert.equal(res.unpaidGroups.length, 2);
  assert.equal(res.lewatCount, 1);
  assert.equal(res.totalSisaAll, 155000);
  // Overdue Budi must come before soon-due Siti
  assert.equal(res.unpaidGroups[0].customerId, "c1");
  assert.equal(res.unpaidGroups[0].totalSisa, 55000);
  assert.equal(res.unpaidGroups[0].status, "lewat");
  assert.equal(res.unpaidGroups[1].customerId, "c2");
  assert.equal(res.unpaidGroups[1].status, "dekat");
});

test("computePiutangFifoPlan pays oldest entry first and clamps overpayment", () => {
  const entries = [
    { id: "new", time: "2026-12-10T10:00:00Z", name: "Budi", total: 40000, paid: false },
    { id: "old", time: "2026-12-01T10:00:00Z", name: "Budi", total: 50000, paid: false, pembayaran: [{ jumlah: 20000, tanggal: "2026-12-02T10:00:00Z" }] },
    { id: "done", time: "2026-11-01T10:00:00Z", name: "Budi", total: 10000, paid: true },
  ];
  const partial = computePiutangFifoPlan(entries, 50000);
  assert.equal(partial.totalSisaSemua, 70000);
  assert.equal(partial.totalDipakai, 50000);
  assert.equal(partial.remainingAfter, 20000);
  assert.deepEqual(partial.allocations, [
    { entryId: "old", bayar: 30000, sudahDibayarSebelum: 20000, sisaSebelum: 30000, isLunasPenuh: true, isPureFullPayment: false },
    { entryId: "new", bayar: 20000, sudahDibayarSebelum: 0, sisaSebelum: 40000, isLunasPenuh: false, isPureFullPayment: false },
  ]);

  const overpay = computePiutangFifoPlan(entries, 999000);
  assert.equal(overpay.totalDipakai, 70000);
  assert.equal(overpay.remainingAfter, 0);
  assert.equal(overpay.allocations[1].isPureFullPayment, true);
});

test("normalizePiutangPaymentMethod maps digital variants to transfer and defaults to tunai", () => {
  assert.equal(normalizePiutangPaymentMethod(), "tunai");
  assert.equal(normalizePiutangPaymentMethod("tunai"), "tunai");
  assert.equal(normalizePiutangPaymentMethod("transfer"), "transfer");
  assert.equal(normalizePiutangPaymentMethod("digital"), "transfer");
  assert.equal(normalizePiutangPaymentMethod("saldo"), "transfer");
});
