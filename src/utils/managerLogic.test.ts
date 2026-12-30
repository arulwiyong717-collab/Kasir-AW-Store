import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCashBreath,
  computeOwnerSafeAllowance,
  simulateWithdrawal,
  simulateLoanOffer,
  buildStockRadar,
  detectShrinkageReason,
} from "./managerLogic.ts";

test("detectShrinkageReason identifies damaged/expired/lost items vs normal opname", () => {
  assert.equal(detectShrinkageReason("Susu rusak 2 pcs"), true);
  assert.equal(detectShrinkageReason("roti kedaluwarsa"), true);
  assert.equal(detectShrinkageReason("botol pecah"), true);
  assert.equal(detectShrinkageReason("stok hilang"), true);
  assert.equal(detectShrinkageReason("Stok opname pagi"), false);
  assert.equal(detectShrinkageReason("hitung ulang rak"), false);
});

test("computeCashBreath reflects real-world mixed cash honestly (Rp5jt cash with Rp4jt consignment/debt)", () => {
  const res = computeCashBreath({
    totalCash: 5_000_000,
    consignmentDebt: 2_500_000,
    supplierDebt: 1_500_000,
    externalDebtTotal: 15_000_000,
    nearTermExternalDebt: 0,
    avgDailyOutflow: 300_000,
    bufferDays: 5,
  });
  assert.equal(res.lockedObligations, 4_000_000);
  assert.equal(res.uangNapas, 1_000_000);
  assert.equal(res.uangNapasMinimal, 1_500_000);
  assert.equal(res.status, "tipis");
});

test("computeOwnerSafeAllowance deducts HPP Ambil Pribadi and owner withdrawals honestly", () => {
  const normal = computeOwnerSafeAllowance({
    labaBersih: 2_000_000,
    hppPrive: 300_000,
    tarikTunaiPemilik: 500_000,
  });
  assert.equal(normal.jatahAmanTarik, 1_200_000);
  assert.equal(normal.isOverdrawn, false);

  const over = computeOwnerSafeAllowance({
    labaBersih: 800_000,
    hppPrive: 300_000,
    tarikTunaiPemilik: 1_500_000,
  });
  assert.equal(over.jatahAmanTarik, -1_000_000);
  assert.equal(over.isOverdrawn, true);
});

test("simulateWithdrawal flags when Rp1.5jt collector payment dips into store capital/titipan", () => {
  const breath = computeCashBreath({
    totalCash: 5_000_000,
    consignmentDebt: 2_500_000,
    supplierDebt: 1_500_000,
    externalDebtTotal: 15_000_000,
    nearTermExternalDebt: 0,
    avgDailyOutflow: 200_000,
    bufferDays: 5,
  });
  const allowance = computeOwnerSafeAllowance({
    labaBersih: 800_000,
    hppPrive: 0,
    tarikTunaiPemilik: 0,
  });
  const sim = simulateWithdrawal({ amount: 1_500_000, cashBreath: breath, ownerAllowance: allowance });
  assert.equal(sim.sisaTotalCash, 3_500_000);
  assert.equal(sim.sisaUangNapas, -500_000);
  assert.equal(sim.coveredByProfit, 800_000);
  assert.equal(sim.dipsIntoCapital, 700_000);
  assert.equal(sim.status, "kritis");
});

test("simulateLoanOffer evaluates flat monthly interest and warns when installment is too heavy", () => {
  const safe = simulateLoanOffer({
    principal: 3_000_000,
    interestRatePercent: 2,
    interestMode: "flat_monthly",
    tenorMonths: 10,
    currentTotalCash: 2_000_000,
    avgMonthlyNetProfit: 2_000_000,
  });
  assert.equal(safe.totalBunga, 600_000);
  assert.equal(safe.totalBayar, 3_600_000);
  assert.equal(safe.cicilanPerBulan, 360_000);
  assert.equal(safe.newStoreCash, 5_000_000);
  assert.equal(safe.ratioToProfitPercent, 18);
  assert.equal(safe.verdict, "aman");

  const risky = simulateLoanOffer({
    principal: 6_000_000,
    interestRatePercent: 5,
    interestMode: "flat_monthly",
    tenorMonths: 6,
    currentTotalCash: 2_000_000,
    avgMonthlyNetProfit: 1_500_000,
  });
  assert.equal(risky.cicilanPerBulan, 1_300_000);
  assert.equal(risky.verdict, "bahaya");
});

test("buildStockRadar separates priority fast-moving restocks from idle slow stock", () => {
  const radar = buildStockRadar([
    { id: "p1", name: "Aqua 600ml", stock: 5, hpp: 2800, price: 4000, trackStock: true, qtySoldPeriod: 90, periodDays: 30 },
    { id: "p2", name: "Mainan Lama", stock: 20, hpp: 15000, price: 25000, trackStock: true, qtySoldPeriod: 0, periodDays: 30 },
    { id: "p3", name: "Kabel Biasa", stock: 4, hpp: 5000, price: 10000, trackStock: true, qtySoldPeriod: 15, periodDays: 30 },
  ]);
  assert.equal(radar.priorityBuy[0].id, "p1");
  assert.equal(radar.holdBack[0].id, "p2");
});
