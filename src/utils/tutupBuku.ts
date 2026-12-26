export interface TutupBukuSlot {
  id: string;
  label: string;
  mode: 'pct' | 'fixed';
  value: number;
  sourcePocket: 'cash' | 'digital';
  destPocket: 'cash' | 'digital';
  targetWalletId?: string;
  enabled: boolean;
}

export interface TutupBukuAllocation extends TutupBukuSlot {
  autoAmount: number;
  amount: number;
  overridden: boolean;
}

export interface WalletLike {
  id: string;
  name: string;
  linkedToStore?: boolean;
  cash?: number;
  digital?: number;
  total?: number;
}

export const STORE_WALLET_ID = 'store-aw';

export function computeTutupBukuAllocations(
  basisProfit: number,
  slots: TutupBukuSlot[],
  overrides: Record<string, number | string | null | undefined> = {},
): TutupBukuAllocation[] {
  const basis = Math.max(0, Math.round(Number(basisProfit) || 0));
  const list = Array.isArray(slots) ? slots : [];
  const ov = overrides && typeof overrides === 'object' ? overrides : {};

  let fixedSum = 0;
  if (basis > 0) {
    list.forEach((s) => {
      if (!s || !s.enabled || s.mode !== 'fixed') return;
      fixedSum += Math.max(0, Math.round(Number(s.value) || 0));
    });
  }
  const remainingAfterFixed = Math.max(0, basis - fixedSum);
  const enabledPctSlots = list.filter(
    (s) => s && s.enabled && s.mode !== 'fixed',
  );
  const totalPct = enabledPctSlots.reduce(
    (acc, s) => acc + Math.max(0, Number(s.value) || 0),
    0,
  );

  const pctAutoAmounts: Record<string, number> = {};
  if (enabledPctSlots.length > 0 && remainingAfterFixed > 0) {
    if (Math.abs(totalPct - 100) <= 0.05) {
      let sumFloor = 0;
      const parts = enabledPctSlots.map((s) => {
        const exact =
          (remainingAfterFixed * Math.max(0, Number(s.value) || 0)) / 100;
        const fl = Math.floor(exact);
        sumFloor += fl;
        return { id: s.id, fl, rem: exact - fl };
      });
      let diff = remainingAfterFixed - sumFloor;
      parts
        .slice()
        .sort((a, b) => b.rem - a.rem)
        .forEach((p) => {
          if (diff > 0) {
            p.fl += 1;
            diff -= 1;
          }
        });
      parts.forEach((p) => {
        pctAutoAmounts[p.id] = p.fl;
      });
    } else {
      enabledPctSlots.forEach((s) => {
        pctAutoAmounts[s.id] = Math.round(
          (remainingAfterFixed * Math.max(0, Number(s.value) || 0)) / 100,
        );
      });
    }
  }

  return list.map((s) => {
    const enabled = s ? s.enabled !== false : false;
    const fixedAmt = Math.max(0, Math.round(Number(s && s.value) || 0));
    const autoAmount =
      !enabled || basis <= 0
        ? 0
        : s.mode === 'fixed'
          ? fixedAmt
          : pctAutoAmounts[s.id] || 0;
    const hasOv =
      Object.prototype.hasOwnProperty.call(ov, s.id) &&
      ov[s.id] !== '' &&
      ov[s.id] !== null &&
      ov[s.id] !== undefined;
    const amount = !enabled
      ? 0
      : hasOv
        ? Math.max(0, Math.round(Number(ov[s.id]) || 0))
        : autoAmount;
    return {
      ...s,
      enabled,
      autoAmount,
      amount,
      overridden: hasOv,
    };
  });
}

export function pickDefaultCoverWallet<T extends WalletLike>(
  wallets: T[],
  savedWalletId?: string,
  storeWalletId: string = STORE_WALLET_ID,
): T | null {
  const pool = (wallets || []).filter(
    (w) => w && !w.linkedToStore && w.id !== storeWalletId,
  );
  if (pool.length === 0) return null;
  if (savedWalletId) {
    const exact = pool.find((w) => w.id === savedWalletId);
    if (exact) return exact;
  }
  const op = pool.find((w) =>
    /operasional/.test(String(w.name || '').toLowerCase()),
  );
  if (op) return op;
  const cad = pool.find((w) =>
    /cadangan|darurat|simpanan/.test(String(w.name || '').toLowerCase()),
  );
  if (cad) return cad;
  return pool[0];
}
