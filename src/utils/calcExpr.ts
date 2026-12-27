export interface CalcResult {
  ok: boolean;
  value: number;
  hasOperator: boolean;
  incomplete?: boolean;
  error?: string;
}

export const CASH_DENOMINATIONS = [100000, 50000, 20000, 10000, 5000, 2000, 1000] as const;

export interface DigitalAccountRow {
  id: string;
  name: string;
  amount: string;
}

export const DEFAULT_DIGITAL_ACCOUNTS: ReadonlyArray<{ id: string; name: string }> = [
  { id: "bank", name: "Bank / Rekening" },
  { id: "dana", name: "DANA" },
  { id: "shopeepay", name: "ShopeePay" },
  { id: "ewallet", name: "GoPay / OVO" },
  { id: "lainnya", name: "Lainnya" },
];

export function hasCalcOperator(raw: string): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  // Ignore leading unary minus on plain negative numbers
  const body = s.startsWith("-") || s.startsWith("−") ? s.slice(1) : s;
  return /[+\-−*×xX/÷:()]/.test(body);
}

function normalizeExprInput(raw: string): string {
  let s = String(raw || "")
    .replace(/\s+/g, "")
    .replace(/[−–—]/g, "-")
    .replace(/[×xX]/g, "*")
    .replace(/[÷:]/g, "/");
  // Strip Indonesian thousand separators (dot followed by exactly 3 digits, repeating)
  // e.g. "50.000+1.250.000" -> "50000+1250000"
  s = s.replace(/\d{1,3}(?:\.\d{3})+(?!\d)/g, (m) => m.replace(/\./g, ""));
  // Convert remaining decimal comma to dot (e.g. "10,5*2" -> "10.5*2")
  s = s.replace(/,/g, ".");
  return s;
}

function parseTokens(expr: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/[0-9.]/.test(ch)) {
      let num = "";
      let dots = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === ".") dots += 1;
        if (dots > 1) return null;
        num += expr[i];
        i += 1;
      }
      if (num === ".") return null;
      tokens.push(num);
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push(ch);
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function evaluateTokens(tokens: string[]): number {
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = () => tokens[pos++];

  const parseFactor = (): number => {
    const t = peek();
    if (t === "+") {
      eat();
      return parseFactor();
    }
    if (t === "-") {
      eat();
      return -parseFactor();
    }
    if (t === "(") {
      eat();
      const val = parseExpr();
      if (peek() !== ")") throw new Error("Kurung tidak lengkap");
      eat();
      return val;
    }
    if (t === undefined || !/^[0-9]*\.?[0-9]+$/.test(t)) {
      throw new Error("Format hitungan salah");
    }
    eat();
    return Number(t);
  };

  const parseTerm = (): number => {
    let val = parseFactor();
    while (peek() === "*" || peek() === "/") {
      const op = eat();
      const rhs = parseFactor();
      if (op === "*") val *= rhs;
      else {
        if (rhs === 0) throw new Error("Tidak bisa dibagi 0");
        val /= rhs;
      }
    }
    return val;
  };

  const parseExpr = (): number => {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = eat();
      const rhs = parseTerm();
      val = op === "+" ? val + rhs : val - rhs;
    }
    return val;
  };

  const out = parseExpr();
  if (pos !== tokens.length) throw new Error("Format hitungan salah");
  if (!Number.isFinite(out)) throw new Error("Hasil tidak valid");
  return out;
}

export function evalCalcExpression(raw: string): CalcResult {
  const str = String(raw || "").trim();
  if (!str) return { ok: true, value: 0, hasOperator: false };
  const hasOp = hasCalcOperator(str);
  const norm = normalizeExprInput(str);
  if (!norm) return { ok: true, value: 0, hasOperator: hasOp };

  // Handle trailing operator while user is still typing (e.g. "50000+")
  let working = norm;
  let incomplete = false;
  while (working.length > 0 && /[+\-*/(]$/.test(working)) {
    working = working.slice(0, -1);
    incomplete = true;
  }
  if (!working) {
    return { ok: true, value: 0, hasOperator: hasOp, incomplete: true };
  }

  // Balance unclosed parentheses during live typing
  const openCount = (working.match(/\(/g) || []).length;
  const closeCount = (working.match(/\)/g) || []).length;
  if (openCount > closeCount) {
    working += ")".repeat(openCount - closeCount);
    incomplete = true;
  }

  const tokens = parseTokens(working);
  if (!tokens) {
    return { ok: false, value: 0, hasOperator: hasOp, error: "Gunakan angka & + − × ÷" };
  }

  try {
    const val = evaluateTokens(tokens);
    return { ok: true, value: Math.round(val), hasOperator: hasOp, incomplete };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Format hitungan salah";
    return { ok: false, value: 0, hasOperator: hasOp, error: message };
  }
}

export function formatCalcValue(n: number): string {
  const v = Math.round(Number(n) || 0);
  if (v === 0) return "";
  return new Intl.NumberFormat("id-ID").format(v);
}

export function sumCashBreakdown(counts: Record<number, number | string>, extraRaw = ""): number {
  let total = 0;
  for (const denom of CASH_DENOMINATIONS) {
    const c = Math.max(0, Math.floor(Number(counts[denom]) || 0));
    total += denom * c;
  }
  if (extraRaw) {
    const extraRes = evalCalcExpression(String(extraRaw));
    if (extraRes.ok) total += Math.max(0, Math.round(extraRes.value));
  }
  return Math.max(0, Math.round(total));
}

export function sumDigitalAccounts(rows: ReadonlyArray<{ amount: string | number }>): number {
  let total = 0;
  for (const r of rows) {
    const res = evalCalcExpression(String(r.amount ?? ""));
    if (res.ok) total += Math.round(res.value);
  }
  return Math.max(0, Math.round(total));
}
