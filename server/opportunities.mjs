import { loadCatalog } from "./catalog.mjs";
import { getSpotObservations } from "./public-spot.mjs";
import { getFundamentals } from "./fundamentals.mjs";
import { getQuoteOptions, conversionIssuer } from "./providers.mjs";
import { createFeed } from "./opportunity-feed.mjs";
import { sizes, usablePool, validQuote } from "../src/opportunity-model.mjs";
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
export function createScanner({
  catalog = loadCatalog,
  spots = getSpotObservations,
  reference = getFundamentals,
  quotes = getQuoteOptions,
  now = Date.now,
} = {}) {
  const feed = createFeed({ catalog, spots, reference, now });
  let active = 0,
    starts = [];
  const checks = new Map();
  const run = async (params) => {
    const key = params.get("route");
    if (key === null) {
      feed.wake();
      return feed.snapshot();
    }
    const amount = Number(params.get("amount"));
    if (!sizes.includes(amount)) fail(400, "Choose a supported order size.");
    const row = feed.lookup(key);
    if (!row?.canQuote || !usablePool(row, now()))
      fail(409, "Refresh the scan before checking this route.");
    const jobKey = JSON.stringify([key, amount]);
    if (checks.has(jobKey)) return checks.get(jobKey);
    starts = starts.filter((t) => now() - t < 60000);
    if (active >= 2 || starts.length >= 30)
      fail(429, "Quote checks are busy. Try again shortly.");
    starts.push(now());
    active++;
    const job = (async () => {
      const stock = (await catalog()).stocks.find(
        (s) => s.id === row.id && s.ticker === row.ticker,
      );
      const matches = stock?.products.filter(
        (p) =>
          p.issuer === row.issuer &&
          p.symbol === row.symbol &&
          !p.halted &&
          !p.wrapped &&
          conversionIssuer(p) &&
          p.deployments.some(
            (d) => d.chain === row.chain && d.address === row.address,
          ),
      );
      if (matches?.length !== 1)
        fail(409, "The contract mapping changed. Refresh the scan.");
      const product = matches[0],
        deployment = product.deployments.find(
          (d) => d.chain === row.chain && d.address === row.address,
        );
      const results = await quotes(product, deployment, String(amount), {
        deadlineAt: Date.now() + 12000,
      });
      const serverAt = now();
      const verified = results
        .filter((q) => validQuote(q, row, amount, serverAt))
        .sort((a, b) => a.effectivePrice - b.effectivePrice);
      return { quotes: verified, serverAt };
    })().finally(() => {
      checks.delete(jobKey);
      active--;
    });
    checks.set(jobKey, job);
    return job;
  };
  return Object.assign(run, { refresh: feed.tick });
}
export const opportunities = createScanner();
