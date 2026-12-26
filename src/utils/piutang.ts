export interface PiutangPembayaran {
  id?: string;
  tanggal: string;
  jumlah: number;
}

export interface PiutangEntry {
  id: string;
  time: string;
  name: string;
  total: number;
  paid?: boolean;
  paidAt?: string | null;
  customerId?: string | null;
  customerPhone?: string;
  pembayaran?: PiutangPembayaran[];
  items?: Array<{ id?: string | null; name?: string; price?: number; qty?: number; hpp?: number }>;
  catatanManual?: boolean;
}

export interface PiutangCustomer {
  id: string;
  nama: string;
  noHp?: string;
  jatuhTempo?: string;
}

export interface PiutangGroup {
  key: string;
  nama: string;
  noHp: string;
  customerId: string | null;
  entries: PiutangEntry[];
  unpaidEntries: PiutangEntry[];
  unpaidCount: number;
  jatuhTempo: string;
  totalSisa: number;
  status: "lewat" | "dekat" | "ok";
}

export function entrySisaPiutang(entry: PiutangEntry): number {
  if (!entry || entry.paid) return 0;
  const dibayar = (entry.pembayaran || []).reduce((s, x) => s + (Number(x.jumlah) || 0), 0);
  return Math.max(0, Math.round((Number(entry.total) || 0) - dibayar));
}

export function groupPiutangList(
  list: PiutangEntry[],
  customers: PiutangCustomer[],
  today: string,
  soonDate?: string
): {
  groups: PiutangGroup[];
  unpaidGroups: PiutangGroup[];
  totalSisaAll: number;
  lewatCount: number;
} {
  const safeList = Array.isArray(list) ? list : [];
  const safeCustomers = Array.isArray(customers) ? customers : [];
  const soon = soonDate || (() => {
    const dt = new Date(`${today}T00:00:00`);
    dt.setDate(dt.getDate() + 3);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  })();

  const map = new Map<string, Omit<PiutangGroup, "unpaidEntries" | "unpaidCount" | "jatuhTempo" | "totalSisa" | "status">>();
  safeList.forEach((p) => {
    if (!p) return;
    const rawName = String(p.name || "").trim();
    const key = p.customerId || `nama:${rawName.toLowerCase()}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        nama: rawName || "Pelanggan",
        noHp: p.customerPhone || "",
        customerId: p.customerId || null,
        entries: [],
      });
    }
    const g = map.get(key)!;
    g.entries.push(p);
    if (p.customerPhone && !g.noHp) g.noHp = p.customerPhone;
  });

  const groups: PiutangGroup[] = Array.from(map.values()).map((g) => {
    const matchedCust = g.customerId
      ? safeCustomers.find((c) => c.id === g.customerId)
      : safeCustomers.find((c) => String(c.nama || "").trim().toLowerCase() === g.nama.toLowerCase());
    const jatuhTempo = matchedCust ? String(matchedCust.jatuhTempo || "") : "";
    const unpaidEntries = g.entries
      .filter((p) => entrySisaPiutang(p) > 0)
      .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
    const totalSisa = unpaidEntries.reduce((s, p) => s + entrySisaPiutang(p), 0);
    const status: "lewat" | "dekat" | "ok" =
      totalSisa > 0 && jatuhTempo
        ? jatuhTempo < today
          ? "lewat"
          : jatuhTempo <= soon
            ? "dekat"
            : "ok"
        : "ok";
    return {
      ...g,
      unpaidEntries,
      unpaidCount: unpaidEntries.length,
      jatuhTempo,
      totalSisa,
      status,
    };
  });

  const rank: Record<string, number> = { lewat: 0, dekat: 1, ok: 2 };
  groups.sort((a, b) => rank[a.status] - rank[b.status] || b.totalSisa - a.totalSisa || a.nama.localeCompare(b.nama));
  const unpaidGroups = groups.filter((g) => g.totalSisa > 0);
  const totalSisaAll = unpaidGroups.reduce((s, g) => s + g.totalSisa, 0);
  const lewatCount = unpaidGroups.filter((g) => g.status === "lewat").length;
  return { groups, unpaidGroups, totalSisaAll, lewatCount };
}

export interface FifoAllocation {
  entryId: string;
  bayar: number;
  sudahDibayarSebelum: number;
  sisaSebelum: number;
  isLunasPenuh: boolean;
  isPureFullPayment: boolean;
}

export function computePiutangFifoPlan(entries: PiutangEntry[], amountInput: number): {
  totalSisaSemua: number;
  totalDipakai: number;
  remainingAfter: number;
  allocations: FifoAllocation[];
} {
  const remainingInput = Math.max(0, Math.round(Number(amountInput) || 0));
  const belumLunas = (Array.isArray(entries) ? entries : [])
    .filter((p) => p && !p.paid)
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  const totalSisaSemua = belumLunas.reduce((s, p) => s + entrySisaPiutang(p), 0);
  const totalDipakai = Math.min(remainingInput, totalSisaSemua);
  let sisaBayar = totalDipakai;
  const allocations: FifoAllocation[] = [];

  for (const entry of belumLunas) {
    if (sisaBayar <= 0) break;
    const sudahDibayarSebelum = (entry.pembayaran || []).reduce((s, p) => s + (Number(p.jumlah) || 0), 0);
    const sisaSebelum = Math.max(0, Math.round((Number(entry.total) || 0) - sudahDibayarSebelum));
    if (sisaSebelum <= 0) continue;
    const bayar = Math.min(sisaBayar, sisaSebelum);
    sisaBayar -= bayar;
    const isLunasPenuh = bayar >= sisaSebelum;
    allocations.push({
      entryId: entry.id,
      bayar,
      sudahDibayarSebelum,
      sisaSebelum,
      isLunasPenuh,
      isPureFullPayment: isLunasPenuh && sudahDibayarSebelum === 0,
    });
  }

  return {
    totalSisaSemua,
    totalDipakai,
    remainingAfter: Math.max(0, totalSisaSemua - totalDipakai),
    allocations,
  };
}

export function normalizePiutangPaymentMethod(method?: string): "tunai" | "transfer" {
  const m = String(method || "").toLowerCase();
  if (m === "transfer" || m === "digital" || m === "saldo" || m === "qris") return "transfer";
  return "tunai";
}
