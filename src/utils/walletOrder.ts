export interface WalletLike {
  id: string;
  name: string;
  order?: number;
  includeInTotal?: boolean;
  total?: number;
}

export function sortWalletsLikeDompetSaya<T extends WalletLike>(wallets: ReadonlyArray<T>): T[] {
  return [...wallets].sort((a, b) => {
    const incA = a.includeInTotal !== false ? 1 : 0;
    const incB = b.includeInTotal !== false ? 1 : 0;
    if (incB !== incA) return incB - incA;
    const orderA = Number.isFinite(Number(a.order)) ? Number(a.order) : 0;
    const orderB = Number.isFinite(Number(b.order)) ? Number(b.order) : 0;
    if (orderA !== orderB) return orderA - orderB;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

export function partitionWalletsForPicker<T extends WalletLike>(wallets: ReadonlyArray<T>): {
  included: T[];
  excluded: T[];
  includedTotal: number;
  excludedTotal: number;
} {
  const sorted = sortWalletsLikeDompetSaya(wallets);
  const included: T[] = [];
  const excluded: T[] = [];
  let includedTotal = 0;
  let excludedTotal = 0;
  for (const w of sorted) {
    const amt = Math.round(Number(w.total) || 0);
    if (w.includeInTotal !== false) {
      included.push(w);
      includedTotal += amt;
    } else {
      excluded.push(w);
      excludedTotal += amt;
    }
  }
  return { included, excluded, includedTotal, excludedTotal };
}
