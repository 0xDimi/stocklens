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
import { createFeed, discover } from "../server/opportunity-feed.mjs";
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
  address: "0x" + "a".repeat(40),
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
  address: "0x" + "b".repeat(40),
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
  category: "Stock",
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
  await run.refresh();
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
  halted = false;
  time += 91000;
  await run.refresh();
  await scan();
  assert.equal(scans, 2);
  time += 300000;
  await assert.rejects(run(params), { status: 409 });
});
test("a reference outage leaves pool comparisons available without inventing a listed price", async () => {
  const run = createScanner({
    now: () => now,
    catalog: async () => ({
      stocks: [
        {
          ...stock,
          products: [
            ...stock.products,
            {
              issuer: "ondo",
              symbol: b.symbol,
              name: "NVIDIA (Ondo Tokenized Stock)",
              deployments: [b],
            },
          ],
        },
      ],
    }),
    spots: async (s, { onObservation }) => {
      onObservation(a);
      onObservation(b);
    },
    reference: async () => {
      throw Error("timeout");
    },
  });
  await run.refresh();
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
  await run.refresh();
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
test("discovery rejects identity collisions, halted and unsupported contracts", async () => {
  const second = { ...stock, id: "US0378331005", ticker: "AAPL" };
  assert.equal((await discover([stock, second])).length, 0);
  assert.equal(
    (await discover([stock, { ...second, category: "Pre-IPO" }])).length,
    0,
  );
  for (const patch of [
    { id: "US67066G1049" },
    { category: "Pre-IPO" },
    { products: [{ ...stock.products[0], halted: true }] },
    {
      products: [
        { ...stock.products[0], deployments: [{ ...a, address: "invalid" }] },
      ],
    },
  ]) {
    assert.equal((await discover([{ ...stock, ...patch }])).length, 0);
  }
  assert.equal((await discover([stock])).length, 1);
});
test("no fixed panel or cap, fair discovery, fresh references and automatic removal", async () => {
  let time = now;
  const make = (ticker, id, n) => ({
    ...stock,
    id,
    ticker,
    products: [
      {
        ...stock.products[0],
        symbol: ticker + "x",
        deployments: [
          { ...a, address: "0x" + n.toString(16).padStart(40, "0") },
        ],
      },
    ],
  });
  function isin(i) {
    const prefix = "US" + String(i).padStart(9, "0");
    for (let d = 0; d < 10; d++) {
      const digits = [...("3028" + prefix.slice(2) + d)].reverse().map(Number);
      if (
        digits.reduce(
          (total, x, j) =>
            total + (((j % 2 ? 2 : 1) * x) % 10) + (j % 2 && x > 4 ? 1 : 0),
          0,
        ) %
          10 ===
        0
      )
        return prefix + d;
    }
  }
  let stocks = Array.from({ length: 140 }, (_, i) =>
    make("ABC" + i, isin(i + 1), i + 1),
  );
  const feed = createFeed({
    catalog: async () => ({ stocks }),
    now: () => time,
    reference: async (s) => ({
      ...ref,
      id: s.id,
      priceRetrievedAt: new Date(time).toISOString(),
      at: time,
    }),
    spots: async (items, { onObservation }) => {
      for (const s of items)
        onObservation({
          ...a,
          symbol: s.ticker + "x",
          at: time,
          id: s.id,
          address: s.products[0].deployments[0].address,
        });
    },
  });
  for (let i = 0; i < 5; i++) {
    await feed.tick();
    time += 25000;
  }
  assert.equal(feed.snapshot().rows.length, 140);
  const extra = make("NEW", isin(150), 150);
  stocks = [extra, ...stocks.slice(1)];
  for (let i = 0; i < 4; i++) {
    time += 30000;
    await feed.tick();
  }
  assert.ok(feed.snapshot().rows.some((r) => r.id === extra.id));
  assert.ok(!feed.snapshot().rows.some((r) => r.id === isin(1)));
  time += 300000;
  assert.equal(feed.snapshot().rows.length, 0);
});
test("slow provider work is shared, publishes partial rows and never blocks reads", async () => {
  let done,
    calls = 0;
  const blocker = new Promise((resolve) => (done = resolve));
  const feed = createFeed({
    catalog: async () => ({ stocks: [stock] }),
    now: () => now,
    reference: async () => blocker,
    spots: async (s, { onObservation }) => {
      calls++;
      onObservation(a);
      await blocker;
    },
  });
  const first = feed.tick();
  assert.equal(feed.tick(), first);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(feed.snapshot().rows.length, 1);
  assert.equal(feed.snapshot().rows[0].reference, null);
  done(ref);
  await first;
  assert.equal(feed.snapshot().rows[0].reference.price, 100);
});
test("disappearing pool cannot keep ranking after successful refresh", async () => {
  let time = now;
  const feed = createFeed({
    catalog: async () => ({ stocks: [stock] }),
    now: () => time,
    reference: async () => ref,
    spots: async (s, { onObservation, onChecked }) => {
      onChecked([{ deployment: a }]);
      if (time === now) onObservation(a);
    },
  });
  await feed.tick();
  assert.equal(feed.snapshot().rows.length, 1);
  time += 95000;
  await feed.tick();
  assert.equal(feed.snapshot().rows.length, 0);
});
test("large unexplained differences stay out of reference and pair rankings", () => {
  let skipped = 0;
  const outlier = { ...a, price: 200, rawPrice: 400 };
  for (const mode of ["listed", "issuers"]) {
    const gaps = rankGaps([outlier, b], mode, now, {
      onOutlier: () => skipped++,
    });
    assert.ok(!gaps.some((g) => g.a === outlier || g.b === outlier));
  }
  assert.equal(skipped, 2);
});
test("a full outage retries the missed batch and never extends an old observation", async () => {
  let t = now,
    attempts = 0;
  const feed = createFeed({
    now: () => t,
    catalog: async () => ({ stocks: [stock] }),
    reference: async () => ref,
    spots: async (items, { onObservation }) => {
      attempts++;
      if (attempts === 2) onObservation(a);
    },
  });
  await feed.tick();
  assert.ok(feed.snapshot().delayed);
  assert.equal(feed.snapshot().scanned, 0);
  t += 5000;
  await feed.tick();
  assert.equal(attempts, 1);
  t += 6000;
  await feed.tick();
  assert.equal(feed.snapshot().rows.length, 1);
  t += 100000;
  await feed.tick();
  assert.ok(feed.snapshot().delayed);
  assert.equal(feed.snapshot().rows[0].at, a.at);
  t += 200000;
  assert.equal(feed.snapshot().rows.length, 0);
});
test("extended network discovery requires matching chain, contract and units", async () => {
  const { getSpotObservations } = await import("../server/public-spot.mjs");
  const s = {
    ...stock,
    products: [
      { ...stock.products[0], deployments: [{ ...a, chain: "Arbitrum" }] },
    ],
  };
  const pair = {
    chainId: "arbitrum",
    baseToken: { address: a.address },
    pairAddress: b.address,
    priceUsd: "10",
    liquidity: { usd: 20000 },
    volume: { h24: 5 },
  };
  let calls = 0;
  const options = {
    now: () => now,
    getSource: async (path) => {
      calls++;
      assert.equal(path, "/tokens/v1/arbitrum/" + a.address);
      return {
        retrievedAt: ref.priceRetrievedAt,
        data: [
          { ...pair, chainId: "ethereum", priceUsd: "100" },
          { ...pair, baseToken: { address: b.address }, priceUsd: "2" },
          pair,
        ],
      };
    },
    getUnits: async () => ({ sharesPerToken: 2, conversionSource: "issuer" }),
  };
  await getSpotObservations([s], options);
  assert.equal(calls, 0);
  const prices = await getSpotObservations([s], {
    ...options,
    discovery: true,
  });
  assert.equal(prices.get(id).price, 5);
  assert.equal(calls, 1);
});
test("missed startup pools retry ahead of the long tail without expanding discovery batches", async () => {
  const { priority } = await import("../server/opportunity-priority.mjs");
  const { validIsin } = await import("../server/issuer-catalog.mjs");
  const ids = [...priority.keys()].slice(0, 24);
  for (let n = 0; ids.length < 240; n++) {
    const code = "US" + String(n).padStart(10, "0");
    if (validIsin(code)) ids.push(code);
  }
  const stocks = ids.map((id, i) => ({
    ...stock,
    id,
    ticker: "TEST" + i,
    products: [
      {
        ...stock.products[0],
        deployments: [
          { ...a, address: "0x" + (i + 1).toString(16).padStart(40, "0") },
        ],
      },
    ],
  }));
  let t = now;
  const batches = [];
  const feed = createFeed({
    now: () => t,
    catalog: async () => ({ stocks }),
    reference: async () => null,
    spots: async (items, { onObservation, onChecked }) => {
      batches.push(items.map((s) => s.id));
      for (const item of items) {
        const deployment = item.products[0].deployments[0];
        onChecked([{ deployment }]);
        if (item.id === ids[0] && batches.length > 1)
          onObservation({
            ...a,
            id: item.id,
            at: t,
            address: deployment.address,
          });
      }
    },
  });
  await feed.tick();
  t += 2000;
  await feed.tick();
  assert.equal(feed.snapshot().rows.length, 0);
  t += 60000;
  await feed.tick();
  assert.ok(batches[2].includes(ids[0]));
  assert.equal(batches[2].length, 90);
  assert.equal(batches[2].filter((id) => !batches[0].includes(id)).length, 66);
  assert.equal(feed.snapshot().rows.length, 1);
});
