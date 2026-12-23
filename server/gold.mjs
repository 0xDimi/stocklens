import { CHAINS } from "./config.mjs";
import { getQuoteOptions } from "./providers.mjs";
import { readContractPools, parseSpotPairs } from "./public-spot.mjs";
import { mapLimit, observeWithin, request, rpc } from "./http.mjs";
import { products, routes } from "./gold-registry.mjs";
import {
  fresh,
  positive,
  ounces,
  usable,
  gap,
  comparable,
} from "../src/gold-model.mjs";
import { fromBaseUnits, toBaseUnits } from "../src/model.mjs";
import { sizes } from "../src/opportunity-model.mjs";

const hoursUrl = "https://hermes.pyth.network/v2/price_feeds?query=XAU%2FUSD";
const feedId =
  "765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2";
const oracle = "0x214eD9Da11D2fbe465a6fc601a91E62EbEc1a0D6";
async function crossCheck() {
  const data = await rpc(CHAINS.Ethereum.rpc(), "eth_call", [
    { to: oracle, data: "0xfeaf968c" },
    "latest",
  ]);
  if (!/^0x[0-9a-f]{320}$/i.test(data)) return null;
  const [round, price, , at, answered] = data
    .slice(2)
    .match(/.{64}/g)
    .map((word) => BigInt("0x" + word));
  if (
    !round ||
    answered < round ||
    price <= 0n ||
    price > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return null;
  return { price: Number(price) / 1e8, at: Number(at) * 1000 };
}
export function normalizeSpot(body, feeds, secondary, now) {
  const feed =
    Array.isArray(feeds) &&
    feeds.find(
      (f) => f.id === feedId && f.attributes?.symbol === "Metal.XAU/USD",
    );
  const hours = feed?.market_hours;
  const at =
    typeof body?.updatedAt === "string" && body.updatedAt.endsWith("Z")
      ? Date.parse(body.updatedAt)
      : NaN;
  const valid =
    body?.symbol === "XAU" &&
    body.currency === "USD" &&
    positive(body.price) &&
    fresh(at, now, 120000);
  const until = hours?.next_close * 1000;
  if (hours?.is_open === false)
    return { state: "closed", ...(valid ? { price: body.price, at } : {}) };
  if (
    !valid ||
    hours?.is_open !== true ||
    !Number.isFinite(until) ||
    until <= now
  )
    return { state: "unavailable" };
  if (
    positive(secondary?.price) &&
    fresh(secondary.at, now, 120000) &&
    Math.abs(gap(body.price, secondary.price)) > 1
  )
    return { state: "conflict" };
  return { price: body.price, at, until, state: "open" };
}
async function reference() {
  const [price, feeds, secondary] = await Promise.all([
    request("https://api.gold-api.com/price/XAU", { timeout: 4500 }).catch(
      () => null,
    ),
    request(hoursUrl, { timeout: 4500 }).catch(() => null),
    observeWithin(crossCheck, 2500).catch(() => null),
  ]);
  return normalizeSpot(price, feeds, secondary, Date.now());
}
export function poolRows(batch, response, now) {
  const at = Date.parse(response?.retrievedAt);
  if (response?.stale || !fresh(at, now)) return [];
  const candidates = batch.map((r) => ({
    stock: { id: r.key },
    product: { symbol: r.symbol, issuer: r.product },
    deployment: r,
  }));
  const seen = new Set(),
    rows = [];
  for (const p of parseSpotPairs(
    response.data,
    candidates,
    response.retrievedAt,
    true,
  )) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const r = p.deployment;
    const row = {
      ...r,
      at,
      rawPrice: p.rawPrice,
      price: p.rawPrice / ounces(r, 1),
      liquidity: p.liquidity,
      volume: p.volume,
      change: p.change,
      pool: p.source,
      venue: p.venue,
    };
    if (usable(row, now)) rows.push(row);
  }
  return rows;
}
export function normalizeBuy(q, r, amount, now) {
  const chain = CHAINS[r.chain];
  if (
    q?.status !== "quoted" ||
    q.issuer !== r.symbol ||
    q.symbol !== r.symbol ||
    q.chain !== r.chain ||
    q.address !== r.address ||
    q.inputAsset !== chain.usdc ||
    q.inputDecimals !== chain.decimals ||
    q.inputAmount !== toBaseUnits(amount, chain.decimals) ||
    q.inputQuantity !== amount ||
    q.outputDecimals !== r.decimals ||
    !positive(q.tokenQuantity) ||
    !fresh(q.fetchedAt, now, 30000) ||
    !Number.isFinite(q.expiresAt) ||
    q.expiresAt <= now ||
    q.expiresAt > q.fetchedAt + 30000 ||
    !q.quoteProvider ||
    !/^https:\/\/(kyberswap\.com|app\.velora\.xyz|raydium\.io|jup\.ag)\//.test(
      q.buyUrl,
    )
  )
    return null;
  if (
    typeof q.outputAmount !== "string" ||
    !/^\d{1,78}$/.test(q.outputAmount) ||
    fromBaseUnits(q.outputAmount, r.decimals) !== q.tokenQuantity
  )
    return null;
  const oz = ounces(r, q.tokenQuantity);
  return {
    key: r.key,
    amount,
    oz,
    price: amount / oz,
    tokens: q.tokenQuantity,
    provider: q.quoteProvider,
    url: q.buyUrl,
    gas: q.networkFeeUsd ?? null,
    impact: q.priceImpactPct ?? null,
    fetchedAt: q.fetchedAt,
    expiresAt: q.expiresAt,
  };
}
const fail = (status, message) => {
  throw Object.assign(Error(message), { status });
};
export function createGold({
  pools = readContractPools,
  spot = reference,
  quotes = getQuoteOptions,
  now = Date.now,
} = {}) {
  let next = 0,
    pending,
    ref = { state: "unavailable" },
    starts = [],
    active = 0;
  const observations = new Map(),
    jobs = new Map();
  const chains = [...new Set(routes.map((r) => r.chain))];
  async function scan() {
    await Promise.all([
      Promise.resolve()
        .then(spot)
        .then((value) => {
          ref = value;
        })
        .catch(() => {
          ref = { state: "unavailable" };
        }),
      mapLimit(chains, 2, async (chain) => {
        const batch = routes.filter((r) => r.chain === chain);
        try {
          const response = await observeWithin(
            () =>
              pools(
                chain,
                batch.map((r) => r.address),
              ),
            5500,
          );
          if (response.stale) return;
          const rows = poolRows(batch, response, now());
          for (const r of batch) observations.delete(r.key);
          for (const row of rows) observations.set(row.key, row);
        } catch {
          /* Keep the original timestamp. Unavailable chains expire independently. */
        }
      }),
    ]);
  }
  function refresh() {
    if (!pending && now() >= next) {
      next = now() + 60000;
      pending = scan().finally(() => {
        pending = null;
      });
    }
    return pending;
  }
  async function run(params) {
    if (!params.has("route")) {
      refresh();
      const serverAt = now();
      const rows = routes.map((r) =>
        usable(observations.get(r.key), serverAt) ? observations.get(r.key) : r,
      );
      return { rows, products, ref, refreshing: !!pending, serverAt };
    }
    const key = params.get("route"),
      amount = Number(params.get("amount")),
      r = observations.get(key);
    if (!sizes.includes(amount)) fail(400, "Unsupported order size.");
    if (!usable(r, now()) || r.liquidity < 10000 || !fresh(r.at, now(), 120000))
      fail(409, "No recent liquid pool. Refresh market data.");
    const jobKey = key + "-" + amount;
    if (jobs.has(jobKey)) return jobs.get(jobKey);
    starts = starts.filter((t) => now() - t < 60000);
    if (active >= 2 || starts.length >= 30)
      fail(429, "Gold quotes busy. Try again shortly.");
    starts.push(now());
    active++;
    const job = (async () => {
      const result = await quotes(
        { issuer: r.symbol, symbol: r.symbol, source: r.source },
        r,
        String(amount),
        { deadlineAt: Date.now() + 9500 },
      );
      const serverAt = now();
      const valid = result
        .map((q) => normalizeBuy(q, r, amount, serverAt))
        .filter(Boolean);
      const current = observations.get(key);
      const offers = valid
        .filter((q) => comparable(q, current, ref, amount, serverAt))
        .sort((a, b) => a.price - b.price);
      return {
        offers,
        serverAt,
        reason: offers.length
          ? null
          : valid.length
            ? "Outside price, impact or freshness limits."
            : "No verified quote returned.",
      };
    })().finally(() => {
      jobs.delete(jobKey);
      active--;
    });
    jobs.set(jobKey, job);
    return job;
  }
  return Object.assign(run, { refresh });
}
export const gold = createGold();
