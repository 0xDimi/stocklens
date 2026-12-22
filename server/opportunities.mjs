import { loadCatalog } from "./catalog.mjs";
import { getSpotObservations } from "./public-spot.mjs";
import { getFundamentals } from "./fundamentals.mjs";
import { getQuoteOptions, conversionIssuer } from "./providers.mjs";
import { mapLimit, observeWithin } from "./http.mjs";
import {
  sizes,
  keyFor,
  usablePool,
  validQuote,
} from "../src/opportunity-model.mjs";
import { CHAINS } from "./config.mjs";
import { supportsQuotes } from "../src/quote-support.mjs";

// A fixed, disclosed panel bounds provider load independently of visitor count.
const panel = new Map(
  Object.entries({
    US67066G1040: "NVDA",
    US0378331005: "AAPL",
    US88160R1014: "TSLA",
    US5949181045: "MSFT",
    US0231351067: "AMZN",
    US02079K3059: "GOOGL",
    US30303M1027: "META",
    US19260Q1076: "COIN",
    US0079031078: "AMD",
    US46090E1038: "QQQ",
    US69608A1088: "PLTR",
    US78462F1030: "SPY",
  }),
);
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
  let pending,
    last,
    active = 0,
    starts = [];
  const checks = new Map();
  async function scan() {
    const all = await catalog();
    const stocks = all.stocks.filter(
      (s) => panel.has(s.id) && panel.get(s.id) === s.ticker,
    );
    const candidates = new Map(),
      refs = new Map();
    const end = Date.now() + 10500;
    await Promise.all([
      spots(stocks, {
        onObservation: (r) => {
          if (panel.has(r.id) && usablePool(r, now()))
            candidates.set(keyFor(r), r);
        },
      }).catch(() => {}),
      mapLimit(stocks, 3, async (stock) => {
        const remaining = end - Date.now();
        if (remaining <= 0) return;
        const ref = await observeWithin(
          () => reference(stock, { priceOnly: true }),
          Math.min(4500, remaining),
        ).catch(() => null);
        if (ref?.id === stock.id) refs.set(stock.id, ref);
      }),
    ]);
    const rows = [];
    for (const r of candidates.values()) {
      if (!usablePool(r, now())) continue;
      const ref = refs.get(r.id);
      const reference = ref
        ? Object.fromEntries(
            [
              "id",
              "price",
              "currency",
              "at",
              "priceStale",
              "stale",
              "priceSession",
              "priceDate",
              "priceSource",
              "priceRetrievedAt",
              "isRealTime",
            ].map((k) => [k, ref[k]]),
          )
        : null;
      rows.push({
        ...r,
        ticker: panel.get(r.id),
        reference,
        canQuote: supportsQuotes(CHAINS[r.chain]),
      });
    }
    return {
      rows,
      scanned: stocks.length,
      panel: [...panel.values()],
      at: now(),
    };
  }
  return async (params) => {
    const key = params.get("route");
    if (key === null) {
      if (!pending && (!last || now() - last.at >= 60000)) {
        pending = scan()
          .then((data) => (last = data))
          .finally(() => (pending = null));
      }
      const data = await (pending || last);
      return { ...data, serverAt: now() };
    }
    const amount = Number(params.get("amount"));
    if (!sizes.includes(amount)) fail(400, "Choose a supported order size.");
    const row = last?.rows.find((r) => keyFor(r) === key);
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
}
export const opportunities = createScanner();
