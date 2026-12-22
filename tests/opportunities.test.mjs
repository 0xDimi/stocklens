import test from "node:test";
import assert from "node:assert/strict";
import {
  rankGaps,
  checkedBuys,
  usablePool,
  keyFor,
  validQuote,
  sizes,
} from "../src/opportunity-model.mjs";
import { createScanner } from "../server/opportunities.mjs";
import { routePage } from "../src/discover.mjs";
import { publicPage } from "../server/public-pages.mjs";
const now = Date.parse("2026-12-22T19:29:45Z");
const id = "US67066G1040";
const ref = {
  id,
  currency: "USD",
  price: 100,
  priceSource: "source",
  priceRetrievedAt: new Date(now).toISOString(),
  isRealTime: true,
  priceSession: "U.S. Trading Session",
  at: now - 45000,
};
const a = {
  id,
  chain: "Ethereum",
  address: "0xabc",
  ticker: "NVDA",
  symbol: "NVDAx",
  issuer: "xstocks",
  price: 98,
  rawPrice: 196,
  sharesPerToken: 2,
  conversionVerified: true,
  conversionSource: "issuer",
  source: "pool",
  currency: "USD",
  liquidity: 12000,
  at: now - 10000,
  reference: ref,
};
const b = {
  ...a,
  symbol: "NVDAon",
  issuer: "ondo",
  address: "0xdef",
  price: 101,
  rawPrice: 202,
};
const quote = {
  ...a,
  priceImpactPct: 1,
  status: "quoted",
  inputQuantity: 1000,
  tokenQuantity: 500 / 101,
  effectivePrice: 101,
  equivalentShares: 1000 / 101,
  fetchedAt: now,
  expiresAt: now + 30000,
};
test("opportunities route has independent navigation and metadata", () => {
  const url = new URL("https://example.com/?page=opportunities");
  assert.equal(routePage(url.searchParams), "opportunities");
  assert.equal(publicPage(url, [], url.origin).canonical, url.href);
});
test("use normalized prices exactly once, with sign, magnitude, direction and depth filters", () => {
  const rows = rankGaps([b, a], "listed", now);
  assert.deepEqual(
    rows.map((g) => g.a.symbol),
    ["NVDAx", "NVDAon"],
  );
  assert.ok(Math.abs(rows[0].gap + 2) < 1e-8);
  assert.equal(rankGaps([a, b], "listed", now, { side: "premium" })[0].a, b);
  assert.equal(rankGaps([a], "listed", now, { minimum: 20000 }).length, 0);
  assert.equal(rankGaps([a], "listed", now, { age: 9000 }).length, 0);
  assert.equal(rankGaps([a], "listed", now, { issuer: "ondo" }).length, 0);
  assert.equal(rankGaps([a], "listed", now, { network: "Solana" }).length, 0);
});
test("expired conversions, retained data and missing inputs cannot rank", () => {
  for (const patch of [
    { sharesPerToken: 1 },
    { conversionVerified: false },
    { conversionSource: null },
    { liquidity: 999 },
    { at: now + 1 },
    { at: now - 300000 },
    { price: Infinity },
    { retained: true },
    { currency: "EUR" },
    { conversionValidUntil: now },
  ])
    assert.equal(usablePool({ ...a, ...patch }, now), false);
});
test("live, extended, unavailable and last close observations stay separate", () => {
  const close = { ...ref, priceSession: "Closed", at: now - 86400000 };
  assert.equal(rankGaps([{ ...a, reference: close }], "close", now).length, 1);
  for (const patch of [
    close,
    { priceSession: "Global Trading Session" },
    { isRealTime: false },
    { priceDate: "2026-12-22" },
    { priceStale: true },
    { stale: true },
    { price: null },
    { currency: "EUR" },
    { id: "other" },
    { at: now - 131000 },
    { priceRetrievedAt: "bad" },
  ])
    assert.equal(
      rankGaps([{ ...a, reference: { ...ref, ...patch } }], "listed", now)
        .length,
      0,
    );
  for (const patch of [
    { at: now - 8 * 86400000 },
    { priceStale: true },
    { priceRetrievedAt: new Date(now - 300000).toISOString() },
  ])
    assert.equal(
      rankGaps([{ ...a, reference: { ...close, ...patch } }], "close", now)
        .length,
      0,
    );
});
test("cross issuer and cross chain pairs require matching identities and synchronized snapshots", () => {
  const other = { ...a, chain: "Solana", price: 99, rawPrice: 198 };
  const rows = [
    a,
    other,
    b,
    { ...b, id: "another" },
    { ...b, at: now - 150000 },
  ];
  assert.equal(rankGaps(rows, "issuers", now).length, 2);
  const gaps = rankGaps(rows, "chains", now);
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0].gap - (99 / 98 - 1) * 100) < 1e-8);
});
test("a pool discount can reverse on a buy check and expires without a winner", () => {
  const items = [{ a, b: ref, quotes: [quote] }];
  assert.ok(checkedBuys(items, 1000, now)[0].gap > 0);
  assert.equal(checkedBuys(items, 1000, now + 30000).length, 0);
  for (const change of [
    { inputQuantity: 100 },
    { address: "bad" },
    { chain: "Base" },
    { priceImpactPct: 6 },
    { conversionSource: null },
    { effectivePrice: 30 },
    { effectivePrice: 120, equivalentShares: 1000 / 120 },
    { fetchedAt: now + 1 },
    { expiresAt: now + 31000 },
  ])
    assert.equal(
      checkedBuys(
        [{ ...items[0], quotes: [{ ...quote, ...change }] }],
        1000,
        now,
      ).length,
      0,
    );
  for (const amount of sizes)
    assert.ok(
      validQuote(
        {
          ...quote,
          inputQuantity: amount,
          tokenQuantity: amount / 202,
          equivalentShares: amount / 101,
        },
        a,
        amount,
        now,
      ),
    );
});
const stock = {
  id,
  ticker: "NVDA",
  products: [
    {
      issuer: "xstocks",
      symbol: "NVDAx",
      source: "https://api.xstocks.fi/api/v2/public/assets/NVDAx",
      deployments: [a],
    },
  ],
};
const params = new URLSearchParams({ route: keyFor(a), amount: 1000 });
test("share scans and quote work, refuse arbitrary contracts, amounts and changed status", async () => {
  let scans = 0,
    calls = 0,
    time = now,
    halted = false;
  const run = createScanner({
    now: () => time,
    catalog: async () => ({
      stocks: [{ ...stock, products: [{ ...stock.products[0], halted }] }],
    }),
    spots: async (stocks, { onObservation }) => {
      scans++;
      onObservation(a);
    },
    reference: async () => ref,
    quotes: async () => {
      calls++;
      return [quote, { ...quote, expiresAt: now }];
    },
  });
  const scan = () => run(new URLSearchParams());
  await Promise.all([scan(), scan(), scan()]);
  assert.equal(scans, 1);
  const results = await Promise.all([run(params), run(params)]);
  assert.equal(calls, 1);
  assert.equal(results[0].quotes.length, 1);
  await assert.rejects(run(new URLSearchParams("route=bad&amount=1000")), {
    status: 409,
  });
  await assert.rejects(run(new URLSearchParams("route=bad&amount=42")), {
    status: 400,
  });
  halted = true;
  await assert.rejects(run(params), { status: 409 });
  time += 61000;
  await scan();
  assert.equal(scans, 2);
  time += 300000;
  await assert.rejects(run(params), { status: 409 });
});
test("a reference outage leaves pool comparisons available without inventing a listed price", async () => {
  const run = createScanner({
    now: () => now,
    catalog: async () => ({ stocks: [stock] }),
    spots: async (s, { onObservation }) => {
      onObservation(a);
      onObservation(b);
    },
    reference: async () => {
      throw Error("timeout");
    },
  });
  const data = await run(new URLSearchParams());
  assert.equal(rankGaps(data.rows, "listed", now).length, 0);
  assert.equal(rankGaps(data.rows, "issuers", now).length, 1);
});
test("provider limits bound quote fanout even when requests use different sizes", async () => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const run = createScanner({
    now: () => now,
    catalog: async () => ({ stocks: [stock] }),
    spots: async (s, { onObservation }) => onObservation(a),
    reference: async () => ref,
    quotes: async () => {
      await wait;
      return [];
    },
  });
  await run(new URLSearchParams());
  const check = (amount) =>
    run(new URLSearchParams({ route: keyFor(a), amount }));
  const pending = [check(100), check(1000)];
  await assert.rejects(check(5000), { status: 429 });
  release();
  await Promise.all(pending);
  for (let i = 0; i < 28; i++) await check(100);
  await assert.rejects(check(100), { status: 429 });
});
