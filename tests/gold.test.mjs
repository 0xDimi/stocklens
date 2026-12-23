import test from "node:test";
import assert from "node:assert/strict";
import { routes, products } from "../server/gold-registry.mjs";
import {
  normalizeSpot,
  poolRows,
  normalizeBuy,
  createGold,
} from "../server/gold.mjs";
import { CHAINS } from "../server/config.mjs";
import {
  GRAMS,
  liveSpot,
  premium,
  opportunities,
  comparable,
  usable,
} from "../src/gold-model.mjs";
const now = 1_800_000_000_000;
const body = {
  price: 4000,
  symbol: "XAU",
  currency: "USD",
  updatedAt: new Date(now).toISOString(),
};
const feed = {
  id: "765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2",
  attributes: { symbol: "Metal.XAU/USD" },
  market_hours: { is_open: true, next_close: now / 1000 + 3600 },
};
const ref = normalizeSpot(body, [feed], null, now);
const [pax, base, sol, xaut] = routes;
function pair(r = pax, price = 4000) {
  return {
    chainId: r.chain.toLowerCase(),
    baseToken: { address: r.address },
    pairAddress: "A".repeat(32),
    volume: { h24: 50 },
    liquidity: { usd: 20000 },
    priceUsd: String(price),
  };
}
const response = (...data) => ({ retrievedAt: body.updatedAt, data });
const row = (r, price) => poolRows([r], response(pair(r, price)), now)[0];
const a = row(pax, 4000);
test("Gold uses four distinct products, verified units and eleven unique chain contracts", () => {
  assert.equal(products.length, 4);
  assert.equal(routes.length, 11);
  assert.equal(new Set(routes.map((r) => r.key)).size, 11);
  assert.equal(
    new Set(routes.map((r) => r.chain + r.address.toLowerCase())).size,
    11,
  );
  assert.deepEqual(
    routes.map((r) => r.decimals),
    [18, 18, 6, 6, 6, 6, 6, 18, 18, 18, 9],
  );
  for (const r of routes) {
    assert.equal(r.unit, r.symbol === "VNXAU" ? "g" : "oz");
    assert(products.some((p) => p.id === r.product));
    assert.match(r.source, /^https:/);
  }
  assert.equal(routes[4].product, "XAUT");
  assert(Math.abs(row(routes.at(-1), 100).price - 100 * GRAMS) < 1e-8);
});
test("spot requires a matching open calendar, USD timestamp and no fresh conflict", () => {
  assert(liveSpot(ref, now));
  assert(!liveSpot(ref, now + 120000));
  assert.equal(premium(ref, 3900, now, now).toFixed(2), "-2.50");
  for (const bad of [
    { currency: "EUR" },
    { price: -1 },
    { symbol: "GLD" },
    { updatedAt: new Date(now + 1).toISOString() },
    { updatedAt: new Date(now - 120000).toISOString() },
  ])
    assert.equal(
      normalizeSpot({ ...body, ...bad }, [feed], null, now).state,
      "unavailable",
    );
  for (const bad of [
    null,
    [],
    [{ ...feed, id: "other" }],
    [{ ...feed, market_hours: { is_open: true, next_close: 1 } }],
  ])
    assert.equal(normalizeSpot(body, bad, null, now).state, "unavailable");
  assert.equal(
    normalizeSpot(body, [feed], { price: 3900, at: now }, now).state,
    "conflict",
  );
  assert.equal(
    normalizeSpot(body, [feed], { price: 3900, at: now - 120001 }, now).state,
    "open",
  );
  const closed = normalizeSpot(
    body,
    [{ ...feed, market_hours: { is_open: false } }],
    null,
    now,
  );
  assert.equal(closed.state, "closed");
  assert.equal(premium(closed, 4100, now, now), null);
});
test("only liquid exact base contracts qualify, preserving the selected pool activity", () => {
  const wrong = { ...pair(), chainId: "base", volume: { h24: 900 } };
  assert.deepEqual(
    poolRows(
      [pax],
      response(wrong, { ...pair(), volume: { h24: 0 } }, pair(xaut)),
      now,
    ),
    [],
  );
  assert.deepEqual(
    poolRows([pax], response(wrong, pair(), pair(pax, 5000)), now),
    [a],
  );
  assert(!usable(a, now + 300000));
  assert(!usable({ ...a, price: 2000 }, now));
  assert.deepEqual(
    poolRows(
      [sol],
      response({
        ...pair(sol),
        baseToken: { address: sol.address.toLowerCase() },
      }),
      now,
    ),
    [],
  );
});
test("rankings separate issuers and networks, reject tiny pools, outliers and unsynchronized snapshots", () => {
  const b = row(base, 4040),
    c = row(xaut, 3920);
  const rows = [a, b, c];
  assert.deepEqual(
    opportunities(rows, ref, now, "spot").map((x) => x.a.key),
    [c.key, b.key],
  );
  assert.equal(opportunities(rows, null, now, "issuer").length, 2);
  assert.equal(opportunities(rows, null, now, "chain").length, 1);
  for (const bad of [
    { ...b, at: now - 120001 },
    { ...b, liquidity: 9999 },
    row(base, 4201),
  ])
    assert.equal(opportunities([a, bad], ref, now, "chain").length, 0);
});
const quote = {
  status: "quoted",
  symbol: "PAXG",
  issuer: "PAXG",
  chain: "Ethereum",
  address: pax.address,
  inputAsset: CHAINS.Ethereum.usdc,
  inputDecimals: 6,
  inputAmount: "1000000000",
  inputQuantity: 1000,
  outputDecimals: 18,
  outputAmount: "250000000000000000",
  tokenQuantity: 0.25,
  quoteProvider: "KyberSwap",
  buyUrl: "https://kyberswap.com/swap/",
  fetchedAt: now,
  expiresAt: now + 30000,
};
test("buy comparison validates contract, size, decimals, units, timing, price and impact", () => {
  const q = normalizeBuy(quote, a, 1000, now);
  assert(comparable(q, a, ref, 1000, now));
  for (const bad of [
    { inputAmount: "1" },
    { outputAmount: "1" },
    { address: base.address },
    { outputDecimals: 6 },
    { chain: "Base" },
    { inputAsset: "USDC" },
    { expiresAt: now },
    { fetchedAt: now + 1 },
    { buyUrl: "https://kyberswap.com.example/" },
  ])
    assert.equal(normalizeBuy({ ...quote, ...bad }, a, 1000, now), null);
  for (const bad of [
    { impact: -6 },
    { impact: 6 },
    { price: 4001 },
    { oz: 1 },
    { amount: 100 },
    { key: base.key },
  ])
    assert(!comparable({ ...q, ...bad }, a, ref, 1000, now));
  assert(!comparable(q, a, ref, 1000, now + 30000));
  assert(!comparable(q, a, { state: "conflict" }, 1000, now));
});
test("background failures preserve dates, expire and recover. Concurrent requests share a quote", async () => {
  let time = now,
    calls = 0,
    down = false;
  const service = createGold({
    now: () => time,
    spot: async () => ref,
    pools: async () => {
      if (down) throw Error();
      return { ...response(pair()), retrievedAt: new Date(time).toISOString() };
    },
    quotes: async () => {
      calls++;
      return [quote];
    },
  });
  const view = () => service(new URLSearchParams());
  assert((await view()).refreshing);
  await service.refresh();
  const route = new URLSearchParams({ route: a.key, amount: 1000 });
  const [x, y] = await Promise.all([service(route), service(route)]);
  assert.equal(calls, 1);
  assert.deepEqual(x, y);
  assert.equal(x.offers.length, 1);
  await assert.rejects(
    service(new URLSearchParams({ route: "other", amount: 1000 })),
    { status: 409 },
  );
  await assert.rejects(
    service(new URLSearchParams({ route: a.key, amount: 2 })),
    { status: 400 },
  );
  for (let i = 1; i < 30; i++) await service(route);
  await assert.rejects(service(route), { status: 429 });
  down = true;
  time += 120000;
  await service.refresh();
  assert.equal((await view()).rows[0].at, now);
  await assert.rejects(service(route), { status: 409 });
  time += 180000;
  await service.refresh();
  assert.equal((await view()).rows[0].price, undefined);
  down = false;
  time += 60000;
  await service.refresh();
  assert.equal((await view()).rows[0].at, time);
});
