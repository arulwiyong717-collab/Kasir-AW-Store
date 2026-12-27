import test from "node:test";
import assert from "node:assert/strict";
import {
  evalCalcExpression,
  hasCalcOperator,
  sumCashBreakdown,
  sumDigitalAccounts,
} from "./calcExpr.ts";

test("evalCalcExpression handles Indonesian thousand separators and basic arithmetic", () => {
  assert.deepEqual(evalCalcExpression("50.000+25.000+10.000"), {
    ok: true,
    value: 85000,
    hasOperator: true,
    incomplete: false,
  });
  assert.equal(evalCalcExpression("100000*2+50000").value, 250000);
  assert.equal(evalCalcExpression("100.000×3−50.000").value, 250000);
  assert.equal(evalCalcExpression("150000/3").value, 50000);
  assert.equal(evalCalcExpression("150.000÷2").value, 75000);
  assert.equal(evalCalcExpression("(20000+5000)*4").value, 100000);
  assert.equal(evalCalcExpression("50000x2").value, 100000);
});

test("evalCalcExpression gracefully handles trailing operators while typing and division by zero", () => {
  const typing = evalCalcExpression("50000+");
  assert.equal(typing.ok, true);
  assert.equal(typing.value, 50000);
  assert.equal(typing.incomplete, true);

  const divZero = evalCalcExpression("100000/0");
  assert.equal(divZero.ok, false);
  assert.equal(divZero.error, "Tidak bisa dibagi 0");

  assert.equal(hasCalcOperator("125.000"), false);
  assert.equal(hasCalcOperator("125.000+50.000"), true);
});

test("sumCashBreakdown sums Indonesian cash denominations plus coin expression", () => {
  const total = sumCashBreakdown({ 100000: 3, 50000: 2, 20000: 1, 5000: 4 }, "2000+1500+500");
  assert.equal(total, 444000);
});

test("sumDigitalAccounts sums Bank, DANA, ShopeePay including inline expressions", () => {
  const total = sumDigitalAccounts([
    { amount: "500.000+125.000" },
    { amount: "250000" },
    { amount: "175.000-25.000" },
    { amount: "" },
  ]);
  assert.equal(total, 1025000);
});
