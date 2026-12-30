import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeMatchText,
  matchProductWithAliases,
  matchWalletByName,
  isBossProtectedAction,
  evaluatePriceJump,
  validateTelegramToken,
  maskSecretTail,
  formatDailyRecapText,
  shouldFailoverStatus,
  computeCooldownMs,
  orderRouterProviders,
  extractJsonObject,
  allocateBatchHpp,
  resolveAssistantDateRange,
  groupPurchasesBySupplier,
  suggestSimilarProducts,
  resolveSpokenProduct,
  checkPriceMismatch,
  checkQtySanity,
  evaluateActionItemsSafety,
  type AssistantProduct,
  type AssistantWallet,
  type RouterProviderConfig,
} from "./assistantLogic.ts";

const sampleProducts: AssistantProduct[] = [
  { id: "p1", name: "Kiko Es Stik", price: 1500, hpp: 1000, stock: 25, trackStock: true },
  { id: "p2", name: "Sukomal Cokelat", price: 5000, hpp: 3800, stock: 12, trackStock: true },
  { id: "p3", name: "Indomie Goreng", price: 3500, hpp: 2800, stock: 40, trackStock: true },
  { id: "p4", name: "Es Krim Aice Cup", price: 5000, hpp: 3500, stock: 18, trackStock: true },
  { id: "p5", name: "Kopi Kapal Api 165g", price: 18000, hpp: 14500, stock: 2, trackStock: true },
];

const sampleWallets: AssistantWallet[] = [
  { id: "kas-aw-store", name: "Kas AW Store", cash: 2100000, digital: 2600000, total: 4700000, linkedToStore: true },
  { id: "w-profit", name: "Profit AW Store", cash: 210000, digital: 0, total: 210000 },
  { id: "w-ops", name: "Dompet Operasional", cash: 150000, digital: 0, total: 150000 },
  { id: "w-abi", name: "Abi", cash: 295000, digital: 0, total: 295000 },
];

test("normalizeMatchText cleans punctuation, accents, and casing", () => {
  assert.equal(normalizeMatchText("  Mie-Goreng! (Spesial) "), "mie goreng spesial");
});

test("matchProductWithAliases prioritizes learned store aliases", () => {
  const res = matchProductWithAliases("mie goreng", sampleProducts, { "mie goreng": "p3" });
  assert.equal(res.best?.id, "p3");
  assert.equal(res.source, "alias");
  assert.equal(res.confidence, 1);
});

test("matchProductWithAliases resolves fuzzy speech typos like 'sokomal'", () => {
  const res = matchProductWithAliases("sokomal", sampleProducts);
  assert.equal(res.best?.id, "p2");
  assert.equal(res.source, "fuzzy");
  assert.ok(res.confidence >= 0.52);
});

test("matchProductWithAliases returns none when product does not exist", () => {
  const res = matchProductWithAliases("televisi samsung 55 inch", sampleProducts);
  assert.equal(res.best, null);
  assert.equal(res.source, "none");
});

test("matchWalletByName defaults to Kas AW Store when empty and matches fuzzy names", () => {
  const def = matchWalletByName("", sampleWallets);
  assert.equal(def.best?.id, "kas-aw-store");
  const ops = matchWalletByName("operasional", sampleWallets);
  assert.equal(ops.best?.id, "w-ops");
  const abi = matchWalletByName("dompet abi", sampleWallets);
  assert.equal(abi.best?.id, "w-abi");
});

test("isBossProtectedAction locks sensitive actions while allowing cashier daily tasks", () => {
  assert.equal(isBossProtectedAction("add_to_cart"), false);
  assert.equal(isBossProtectedAction("record_pribadi"), false);
  assert.equal(isBossProtectedAction("add_note"), false);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "price" }), false);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "stock" }), false);
  assert.equal(isBossProtectedAction("add_wallet_tx", { walletId: "kas-aw-store" }), false);

  assert.equal(isBossProtectedAction("add_wallet_tx", { walletId: "w-abi" }), true);
  assert.equal(isBossProtectedAction("delete_tx"), true);
  assert.equal(isBossProtectedAction("adjust_wallet"), true);
  assert.equal(isBossProtectedAction("purchase_stock"), true);
  assert.equal(isBossProtectedAction("update_product_price"), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "profit" }), true);
  assert.equal(isBossProtectedAction("adjust_stock"), true);
  assert.equal(isBossProtectedAction("record_piutang"), false);
  assert.equal(isBossProtectedAction("pay_piutang"), false);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "hpp" }), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "wallets" }), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "purchases" }), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "expenses" }), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "utang" }), true);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "notes" }), false);
  assert.equal(isBossProtectedAction("check_info", { infoTopic: "piutang" }), false);
});

test("evaluatePriceJump detects meaningful purchase cost increases", () => {
  const jump = evaluatePriceJump(14500, 15800);
  assert.equal(jump.jumped, true);
  assert.equal(jump.delta, 1300);
  assert.equal(jump.pct, 9);

  const flat = evaluatePriceJump(10000, 10200);
  assert.equal(flat.jumped, false);
  assert.equal(evaluatePriceJump(0, 12000).jumped, false);
});

test("validateTelegramToken and maskSecretTail protect bot tokens", () => {
  assert.equal(validateTelegramToken("123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw"), true);
  assert.equal(validateTelegramToken("not-a-token"), false);
  assert.equal(maskSecretTail("123456789"), "*****6789");
});

test("formatDailyRecapText produces readable Indonesian closing summary", () => {
  const txt = formatDailyRecapText({
    storeName: "AW Store",
    dateLabel: "28 Des 2026",
    salesCount: 12,
    omzet: 450000,
    tunai: 300000,
    nonTunai: 150000,
    pengeluaran: 20000,
    topItems: [{ name: "Indomie Goreng", qty: 10 }],
    lowStockItems: [{ name: "Kopi Kapal Api 165g", stock: 2 }],
    pribadiItems: [{ penerima: "Putri", summary: "Es Krim 1" }],
  });
  assert.ok(txt.includes("AW Store"));
  assert.ok(txt.includes("Rp 450.000"));
  assert.ok(txt.includes("Indomie Goreng (10)"));
  assert.ok(txt.includes("Putri (Es Krim 1)"));
});

test("shouldFailoverStatus flags rate limits, missing routes, auth, and server errors", () => {
  assert.equal(shouldFailoverStatus(429), true);
  assert.equal(shouldFailoverStatus(404), true);
  assert.equal(shouldFailoverStatus(401), true);
  assert.equal(shouldFailoverStatus(408), true);
  assert.equal(shouldFailoverStatus(502), true);
  assert.equal(shouldFailoverStatus(503), true);
  assert.equal(shouldFailoverStatus(400), false);
  assert.equal(shouldFailoverStatus(200), false);
});

test("computeCooldownMs applies longer cooldown to rate limits and missing server routes", () => {
  assert.equal(computeCooldownMs(429), 60_000);
  assert.equal(computeCooldownMs(404), 600_000);
  assert.equal(computeCooldownMs(503), 20_000);
});

test("orderRouterProviders skips disabled entries and moves cooled-down providers behind ready ones", () => {
  const list: RouterProviderConfig[] = [
    { id: "server", name: "Server", type: "server", enabled: true },
    { id: "openrouter", name: "OpenRouter", type: "openai", baseUrl: "https://openrouter.ai/api/v1/chat/completions", apiKey: "k", model: "m", enabled: true },
    { id: "groq", name: "Groq", type: "openai", baseUrl: "https://api.groq.com/openai/v1/chat/completions", apiKey: "k", model: "m", enabled: true },
    { id: "off", name: "Disabled", type: "openai", enabled: false },
  ];
  const now = 1_000_000;
  const ordered = orderRouterProviders(list, { server: now + 30_000, groq: now - 1000 }, now);
  assert.deepEqual(ordered.map((p) => p.id), ["openrouter", "groq", "server"]);
});

test("extractJsonObject parses plain, markdown-fenced, and wrapped JSON responses", () => {
  assert.deepEqual(extractJsonObject('{"replyText":"Siap"}'), { replyText: "Siap" });
  assert.deepEqual(
    extractJsonObject('Berikut hasilnya:\n```json\n{"transcript":"kiko 1","actions":[]}\n```'),
    { transcript: "kiko 1", actions: [] },
  );
  assert.deepEqual(extractJsonObject('Halo! {"ok":true,"n":2} terima kasih'), { ok: true, n: 2 });
  assert.deepEqual(extractJsonObject("bukan json"), {});
});

test("allocateBatchHpp splits Shopee ongkir/fee proportionally to exact Rupiah total", () => {
  // Toys Center Group 01 screenshot: 20pcs gantungan kunci (13.500) + 12pcs kalung dora (9.750) = 23.250; Total Shopee = 25.250
  const toys = allocateBatchHpp(
    [
      { name: "Gantungan Kunci Snack Mix", totalPcs: 20, lineSubtotal: 13500 },
      { name: "Mainan Kalung Dora", totalPcs: 12, lineSubtotal: 9750 },
    ],
    25250,
  );
  assert.equal(toys.rawSubtotal, 23250);
  assert.equal(toys.extraFee, 2000);
  assert.equal(toys.rows[0].allocatedTotal + toys.rows[1].allocatedTotal, 25250);
  assert.equal(toys.rows[0].hppPerPcs, Math.round(toys.rows[0].allocatedTotal / 20));
  assert.equal(toys.rows[1].hppPerPcs, Math.round(toys.rows[1].allocatedTotal / 12));

  // Online Shope Terpercaya screenshot: 5 pcs Pulpen Suntikan, raw 11.763, Total Shopee 13.663
  const pen = allocateBatchHpp(
    [{ name: "Pulpen Suntikan", totalPcs: 5, lineSubtotal: 11763 }],
    13663,
  );
  assert.equal(pen.extraFee, 1900);
  assert.equal(pen.rows[0].hppPerPcs, 2733);

  // Without override uses exact raw subtotal
  const exact = allocateBatchHpp([{ name: "Pensil Warna", totalPcs: 5, lineSubtotal: 8485 }], 0);
  assert.equal(exact.extraFee, 0);
  assert.equal(exact.rows[0].hppPerPcs, 1697);
});

test("resolveAssistantDateRange maps Indonesian presets and custom dates", () => {
  const today = resolveAssistantDateRange({}, "2026-12-29");
  assert.equal(today.startStr, "2026-12-29");
  assert.equal(today.endStr, "2026-12-29");
  assert.equal(today.label, "Hari Ini");

  const yest = resolveAssistantDateRange({ dateRange: "kemarin" }, "2026-12-29");
  assert.equal(yest.startStr, "2026-12-28");
  assert.equal(yest.endStr, "2026-12-28");

  const week = resolveAssistantDateRange({ dateRange: "week" }, "2026-12-29");
  assert.equal(week.startStr, "2026-12-23");
  assert.equal(week.endStr, "2026-12-29");

  const month = resolveAssistantDateRange({ dateRange: "bulan_ini" }, "2026-12-29");
  assert.equal(month.startStr, "2026-12-01");
  assert.equal(month.endStr, "2026-12-29");

  const custom = resolveAssistantDateRange({ dateStart: "2026-12-20", dateEnd: "2026-12-25" }, "2026-12-29");
  assert.equal(custom.startStr, "2026-12-20");
  assert.equal(custom.endStr, "2026-12-25");
});

test("groupPurchasesBySupplier groups by shop, deduplicates matching kas entry, and filters by query", () => {
  const hppRows = [
    { _date: "2026-12-29", produkNama: "Pulpen Suntika", supplierNama: "Shopee - Online Shope Terpercaya", qty: 5, hpp: 2832, totalBiaya: 14159 },
    { _date: "2026-12-29", produkNama: "Pensil Warna", supplierNama: "Shopee - Stationix.1524", qty: 5, hpp: 2046, totalBiaya: 10231 },
    { _date: "2026-12-29", produkNama: "Gantungan Kunci", supplierNama: "Shopee - Toys Center", qty: 20, hpp: 708, totalBiaya: 14159 },
    { _date: "2026-12-29", produkNama: "Mainan Kalung", supplierNama: "Shopee - Toys Center", qty: 12, hpp: 853, totalBiaya: 10231 },
  ];
  const kasRows = [
    // Matching auto-recorded kas entry for same day total (48780) -> MUST be skipped to avoid double-counting!
    { _date: "2026-12-29", type: "keluar", kategori: "Belanja Produk (Stok)", supplier: "Shopee", jumlah: 48780, keterangan: "Belanja nota AI (Shopee)" },
    // Operational expense -> MUST NOT appear in purchases
    { _date: "2026-12-29", type: "keluar", kategori: "Operasional", supplier: "PLN", jumlah: 100000, keterangan: "Token Listrik" },
  ];

  const all = groupPurchasesBySupplier(hppRows, kasRows);
  assert.equal(all.supplierCount, 3);
  assert.equal(all.totalPcs, 42);
  assert.equal(all.totalAmount, 48780);
  assert.equal(all.groups[0].supplierName, "Shopee - Toys Center");
  assert.equal(all.groups[0].totalAmount, 24390);

  const filtered = groupPurchasesBySupplier(hppRows, kasRows, "stationix");
  assert.equal(filtered.supplierCount, 1);
  assert.equal(filtered.totalAmount, 10231);

  // Unmatched manual kas stock purchase (no riwayat-hpp on that day) IS included
  const manualOnly = groupPurchasesBySupplier(
    [],
    [{ _date: "2026-12-28", type: "keluar", kategori: "Belanja Produk (Stok)", supplier: "Toko Grosir Jaya", jumlah: 250000, keterangan: "Kulakan snack" }],
  );
  assert.equal(manualOnly.supplierCount, 1);
  assert.equal(manualOnly.totalAmount, 250000);
  assert.equal(manualOnly.groups[0].items[0].isKasOnly, true);
});

test("suggestSimilarProducts maps Indonesian receipt abbreviations to existing store products", () => {
  const catalog = [
    { id: "p1", name: "Pulpen Hitam AE7", price: 2500, stock: 12 },
    { id: "p2", name: "Pulpen Biru Standard", price: 2500, stock: 8 },
    { id: "p3", name: "Tisu Nice 250s", price: 11000, stock: 5 },
    { id: "p4", name: "Lakban Bening 45mm", price: 12000, stock: 4 },
    { id: "p5", name: "Baterai ABC Alkaline AA", price: 15000, stock: 10 },
  ];

  const penMatches = suggestSimilarProducts("BOLPOIN STD AE7 0.5 HTM", catalog, {}, 3);
  assert.ok(penMatches.length >= 1, "should suggest pulpen");
  assert.equal(penMatches[0].id, "p1");

  const tissueMatches = suggestSimilarProducts("TISSUE NICE FACIAL 250S ORIGINAL PROMO", catalog, {}, 3);
  assert.ok(tissueMatches.length >= 1);
  assert.equal(tissueMatches[0].id, "p3");

  const batteryMatches = suggestSimilarProducts("BATRE ABC AA PCS MURAH", catalog, {}, 3);
  assert.ok(batteryMatches.length >= 1);
  assert.equal(batteryMatches[0].id, "p5");

  const unrelated = suggestSimilarProducts("SEPATU OLAHRAGA NIKE AIR", catalog, {}, 3);
  assert.equal(unrelated.length, 0);

  // Respects existing aliases for recall
  const viaAlias = suggestSimilarProducts("pena kantor hitam", catalog, { "pulpen kantor": "p1" }, 3);
  assert.ok(viaAlias.length >= 1);
  assert.equal(viaAlias[0].id, "p1");
});

const warungCatalog: AssistantProduct[] = [
  { id: "bb", name: "Big Babol Strawberry", price: 1000, hpp: 700, stock: 40, category: "Permen" },
  { id: "tg", name: "Teh Gelas Cup", price: 1000, hpp: 700, stock: 30, category: "Minuman" },
  { id: "tb", name: "Teh Botol Sosro 350ml", price: 4000, hpp: 2900, stock: 18, category: "Minuman" },
  { id: "ek1", name: "Es Krim Aice Cup", price: 3000, hpp: 2000, stock: 15, category: "Es" },
  { id: "ek2", name: "Es Krim Coklat Stik", price: 5000, hpp: 3500, stock: 10, category: "Es" },
  { id: "ek3", name: "Es Krim Magnum Almond", price: 12000, hpp: 9000, stock: 4, category: "Es" },
  { id: "aq", name: "Aqua 600ml", price: 4000, hpp: 2500, stock: 22, category: "Minuman" },
  { id: "lm", name: "Le Minerale 600ml", price: 3500, hpp: 2300, stock: 14, category: "Minuman" },
  { id: "im", name: "Indomie Goreng", price: 3500, hpp: 2800, stock: 45, category: "Mie" },
];

test("field sim: 'permen karet' suggests Big Babol instead of silently failing or guessing wrong", () => {
  const res = resolveSpokenProduct({ spokenName: "permen karet", products: warungCatalog });
  assert.equal(res.status, "ambiguous");
  assert.equal(res.best, null);
  assert.equal(res.source, "generic");
  assert.ok(res.candidates.some((c) => c.product.id === "bb"), "must suggest Big Babol");

  // After user taps 'Ingat alias', next time it matches Big Babol automatically
  const afterAlias = resolveSpokenProduct({
    spokenName: "permen karet",
    products: warungCatalog,
    aliasMap: { "permen karet": "bb" },
  });
  assert.equal(afterAlias.status, "matched");
  assert.equal(afterAlias.best?.id, "bb");
  assert.equal(afterAlias.source, "alias");
});

test("field sim: rejects hallucinated AI productId when 'teh pucuk' is wrongly mapped to 'Teh Gelas'", () => {
  const res = resolveSpokenProduct({
    spokenName: "teh pucuk",
    productId: "tg",
    productName: "Teh Gelas Cup",
    products: warungCatalog,
  });
  assert.equal(res.rejectedAiId, true);
  assert.equal(res.status, "ambiguous");
  assert.equal(res.best, null);
  assert.ok(res.candidates.length >= 1);
});

test("field sim: ambiguous generic 'es krim' lists all variants with different prices", () => {
  const res = resolveSpokenProduct({ spokenName: "es krim", products: warungCatalog });
  assert.equal(res.status, "ambiguous");
  assert.equal(res.best, null);
  assert.ok(res.candidates.length >= 3);
});

test("field sim: spoken price helps rank 'Teh Botol' (4rb) above 'Teh Gelas' (1rb)", () => {
  const res = resolveSpokenProduct({ spokenName: "teh", spokenPrice: 4000, products: warungCatalog });
  assert.ok(res.candidates.length >= 2);
  assert.equal(res.candidates[0].product.id, "tb");
});

test("field sim: flags price_mismatch when family says 'teh gelas' Rp 4.000 vs data Rp 1.000", () => {
  const pm = checkPriceMismatch(4000, 1000);
  assert.equal(pm.mismatch, true);
  assert.equal(pm.diff, 3000);

  const res = resolveSpokenProduct({
    spokenName: "teh gelas cup",
    spokenPrice: 4000,
    products: warungCatalog,
  });
  assert.equal(res.status, "price_mismatch");
  assert.equal(res.priceMismatch, true);
  assert.equal(res.best?.id, "tg");
});

test("field sim: flags truly missing items as not_found with zero silent guessing", () => {
  const res = resolveSpokenProduct({ spokenName: "charger iphone 15 pro", products: warungCatalog });
  assert.equal(res.status, "not_found");
  assert.equal(res.best, null);
  assert.equal(res.candidates.length, 0);
});

test("field sim: catches STT price-as-qty mistake ('ambil 1000 es krim')", () => {
  const q1 = checkQtySanity(1000, true);
  assert.equal(q1.suspicious, true);
  assert.match(q1.warning, /harga/i);

  const q2 = checkQtySanity(2, true);
  assert.equal(q2.suspicious, false);
});

test("field sim: evaluateActionItemsSafety blocks unsafe orders and allows exact unambiguous ones", () => {
  const safe = evaluateActionItemsSafety(
    [{ spokenName: "Aqua 600ml", qty: 2 }, { spokenName: "Indomie Goreng", qty: 3 }],
    warungCatalog,
  );
  assert.equal(safe.allSafe, true);
  assert.equal(safe.needsConfirmation, false);
  assert.equal(safe.resolvedCount, 2);

  const unsafe = evaluateActionItemsSafety(
    [
      { spokenName: "Aqua 600ml", qty: 1 },
      { spokenName: "permen karet", qty: 2 },
      { spokenName: "teh pucuk", productId: "tg", qty: 1 },
    ],
    warungCatalog,
  );
  assert.equal(unsafe.allSafe, false);
  assert.equal(unsafe.needsConfirmation, true);
  assert.equal(unsafe.ambiguousCount, 2);

  const qtyTrap = evaluateActionItemsSafety(
    [{ spokenName: "Aqua 600ml", qty: 4000 }],
    warungCatalog,
  );
  assert.equal(qtyTrap.allSafe, false);
  assert.equal(qtyTrap.qtySuspiciousCount, 1);
});

test("field sim: 'air mineral' suggests Aqua and Le Minerale without blind auto-match", () => {
  const res = resolveSpokenProduct({ spokenName: "air mineral", products: warungCatalog });
  assert.equal(res.status, "ambiguous");
  assert.equal(res.best, null);
  const ids = res.candidates.map((c) => c.product.id);
  assert.ok(ids.includes("aq") && ids.includes("lm"));
});

