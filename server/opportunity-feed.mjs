import { validIsin, contractKey } from "./issuer-catalog.mjs";
import { validAddress, CHAINS } from "./config.mjs";
import { conversionIssuer } from "./providers.mjs";
import { supportsSpotDiscovery } from "./public-spot.mjs";
import { priority } from "./opportunity-priority.mjs";
import { keyFor, usablePool } from "../src/opportunity-model.mjs";
import { supportsQuotes } from "../src/quote-support.mjs";
import { setImmediate as yieldTurn } from "node:timers/promises";

const byPriority = (a, b) =>
  (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity) ||
  b.products.length - a.products.length ||
  a.id.localeCompare(b.id);

// Reject collisions even when the competing record is halted or unclassified.
export async function discover(stocks) {
  const seen = new Set(),
    conflicts = new Set(),
    ids = new Set(),
    duplicates = new Set();
  const candidates = [];
  let n = 0;
  for (const stock of stocks) {
    if (++n % 200 === 0) await yieldTurn();
    if (ids.has(stock.id)) duplicates.add(stock.id);
    ids.add(stock.id);
    const eligible =
      validIsin(stock.id) &&
      typeof stock.ticker === "string" &&
      /^[A-Z0-9.\-]{1,12}$/.test(stock.ticker) &&
      ["Stock", "ETF", "Listed security"].includes(stock.category);
    const products = [];
    for (const p of stock.products) {
      const deployments = p.deployments.filter((d) => {
        if (
          !supportsSpotDiscovery(d.chain) ||
          !validAddress(d.chain, d.address)
        )
          return false;
        const key = contractKey(d);
        if (seen.has(key)) conflicts.add(key);
        seen.add(key);
        return true;
      });
      if (
        eligible &&
        deployments.length &&
        !p.wrapped &&
        !p.halted &&
        conversionIssuer(p)
      )
        products.push({ ...p, deployments });
    }
    if (products.length) candidates.push({ ...stock, products });
  }
  for (const s of candidates) {
    for (const p of s.products)
      p.deployments = p.deployments.filter(
        (d) => !conflicts.has(contractKey(d)),
      );
    s.products = s.products.filter((p) => p.deployments.length);
  }
  return candidates
    .filter((s) => s.products.length && !duplicates.has(s.id))
    .sort(byPriority);
}
function sameListing(a, b) {
  return (
    !!a &&
    !!b &&
    a.id === b.id &&
    a.ticker === b.ticker &&
    a.name === b.name &&
    a.category === b.category &&
    a.exchange === b.exchange
  );
}
function matches(s, r) {
  return s?.products.some(
    (p) =>
      p.issuer === r.issuer &&
      p.symbol === r.symbol &&
      p.deployments.some((d) => d.chain === r.chain && d.address === r.address),
  );
}
const fields = [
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
];
function compact(ref, id) {
  return ref?.id === id
    ? Object.fromEntries(fields.map((k) => [k, ref[k]]))
    : null;
}

export function createFeed({ catalog, spots, reference, now }) {
  let universe = [],
    source,
    at = 0,
    nextDiscovery = 0,
    nextCatalog = 0,
    nextWork = 0,
    pending,
    timer,
    until = 0,
    failures = 0;
  const tracked = new Map(),
    history = new Map(),
    pool = new Map(),
    refs = new Map();
  let initial = true;
  // A slow listed-price provider must never block the next pool refresh.
  const queued = new Map(),
    inflight = new Set();
  let index = new Map();
  function drain() {
    while (inflight.size < 2 && queued.size) {
      const [id, requested] = queued.entries().next().value;
      queued.delete(id);
      const stock = index.get(id);
      if (!stock || now() - requested > 90000) continue;
      inflight.add(id);
      void (async () => {
        let result;
        try {
          result = await reference(stock, { priceOnly: true, retention: null });
        } catch {}
        if (sameListing(index.get(id), stock)) {
          refs.set(id, compact(result, id));
          at = now();
        }
        inflight.delete(id);
        drain();
      })();
    }
  }
  function requestPrice(stock) {
    if (inflight.has(stock.id) || queued.size >= 100) return;
    queued.set(stock.id, now());
    drain();
  }
  async function reconcile() {
    if (now() < nextCatalog) return;
    const { stocks } = await catalog();
    if (source?.deref() !== stocks) {
      const candidates = await discover(stocks);
      source = new WeakRef(stocks);
      universe = candidates;
      const previous = index;
      index = new Map(candidates.map((s) => [s.id, s]));
      for (const id of refs.keys()) {
        if (!sameListing(previous.get(id), index.get(id))) refs.delete(id);
      }
      for (const [key, r] of pool) {
        const stock = index.get(r.id);
        if (!sameListing(stock, previous.get(r.id)) || !matches(stock, r))
          pool.delete(key);
      }
      for (const id of history.keys()) {
        const current = index.get(id);
        if (!sameListing(current, previous.get(id))) {
          history.delete(id);
          tracked.delete(id);
          refs.delete(id);
        }
      }
    }
    nextCatalog = now() + 60000;
  }
  function prune() {
    for (const [k, r] of pool) if (!usablePool(r, now())) pool.delete(k);
  }
  function snapshot() {
    prune();
    const rows = Array.from(pool.values(), (r) => ({
      ...r,
      reference: refs.get(r.id) ?? null,
    }));
    const monitored = new Set([...tracked.keys(), ...rows.map((r) => r.id)])
      .size;
    return {
      at,
      serverAt: now(),
      rows,
      scanned: [...history.values()].filter((h) => h.attempted).length,
      candidates: universe.length,
      monitored,
      warming: initial || (!rows.length && !!pending),
      delayed: failures > 0,
      panel: [...new Set(rows.map((r) => r.ticker))],
    };
  }
  async function cycle() {
    await reconcile();
    prune();
    const t = now();
    const due = universe
      .filter((s) => tracked.has(s.id) && tracked.get(s.id).due <= t)
      .sort((a, b) => tracked.get(a.id).due - tracked.get(b.id).due);
    // Reserve regular discovery turns, including when many liquid assets are due.
    const explore =
      !initial && t < nextDiscovery
        ? []
        : universe
            .filter((s) => !history.has(s.id) || t >= history.get(s.id).retry)
            .sort(
              (a, b) =>
                (history.get(a.id)?.full ?? 0) - (history.get(b.id)?.full ?? 0),
            );
    // Give incomplete startup batches a second pass after the provider cache
    // expires. Reserve at most 24 of the existing 90 discovery slots, leaving
    // room for new listings even during a prolonged partial outage.
    if (!initial && explore.length) {
      const retries = explore
        .filter((s) => history.get(s.id)?.recover)
        .slice(0, 24);
      const priorityIds = new Set(retries.map((s) => s.id));
      explore.sort(
        (a, b) => Number(priorityIds.has(b.id)) - Number(priorityIds.has(a.id)),
      );
    }
    const starting = initial && explore.length > 0;
    const wide =
      starting ||
      (t >= nextDiscovery && explore.length && (!due.length || pool.size > 0));
    const batch = wide
      ? explore.slice(0, starting ? 24 : 90)
      : due.slice(0, 26);
    if (!batch.length) {
      initial = false;
      nextWork = t + 2500;
      return;
    }
    const lookup = new Map(batch.map((s) => [s.id, s]));
    const checked = new Set(),
      received = new Set(),
      found = new Map();
    // Refresh only known contracts between full sweeps.
    const targets = wide
      ? batch
      : batch.map((s) => {
          const known = tracked.get(s.id).contracts;
          return {
            ...s,
            products: s.products
              .map((p) => ({
                ...p,
                deployments: p.deployments.filter((d) =>
                  known.has(contractKey(d)),
                ),
              }))
              .filter((p) => p.deployments.length),
          };
        });
    let accepting = true;
    await spots(targets, {
      discovery: true,
      budgetMs: wide && !starting ? 18000 : 12000,
      onChecked: (list) => {
        for (const { deployment } of list) checked.add(contractKey(deployment));
      },
      onObservation: (r) => {
        const stock = lookup.get(r.id);
        if (!accepting || !stock || !matches(stock, r) || !usablePool(r, now()))
          return;
        const key = keyFor(r);
        received.add(key);
        const { basis, apiSource, ...observation } = r;
        pool.set(key, {
          ...observation,
          category: stock.category,
          ticker: stock.ticker,
          canQuote: supportsQuotes(CHAINS[r.chain]),
        });
        if (!found.has(r.id)) {
          found.set(r.id, { contracts: new Set(), depth: 0 });
          requestPrice(stock);
        }
        const entry = found.get(r.id);
        entry.contracts.add(contractKey(r));
        entry.depth = Math.max(entry.depth, r.liquidity);
        at = now();
      },
    });
    accepting = false;
    if (!checked.size && !received.size) {
      failures++;
      nextWork = now() + Math.min(60000, 10000 * failures);
      return;
    }
    // A fresh successful response supersedes a missing pool or failed conversion.
    for (const [key, r] of pool)
      if (checked.has(contractKey(r)) && !received.has(key)) pool.delete(key);

    for (const stock of batch) {
      const id = stock.id;
      if (wide) {
        const attempted =
          found.has(id) ||
          stock.products.some((p) =>
            p.deployments.some((d) => checked.has(contractKey(d))),
          );
        const recover =
          starting &&
          priority.has(id) &&
          (!found.has(id) || found.size * 2 < batch.length);
        history.set(id, {
          full: t,
          attempted,
          recover,
          retry: t + (recover ? 60000 : attempted ? 1800000 : 180000),
        });
      }
      const entry = found.get(id),
        prior = tracked.get(id);
      if (entry) {
        if (prior)
          for (const key of prior.contracts)
            if (!checked.has(key)) entry.contracts.add(key);
        const interval =
          entry.depth >= 100000 ? 60000 : entry.depth >= 10000 ? 85000 : 125000;
        tracked.set(id, { ...entry, due: now() + interval, misses: 0 });
      } else if (prior && prior.misses < 2) {
        prior.misses++;
        prior.due = now() + 60000;
      } else {
        tracked.delete(id);
        refs.delete(id);
        if (prior && !wide && history.has(id)) {
          history.get(id).recover = true;
          history.get(id).retry = now() + 60000;
        }
      }
    }
    if (wide && !starting) nextDiscovery = t + 45000;
    initial =
      starting &&
      universe.some((s) => priority.has(s.id) && !history.has(s.id));
    failures = 0;
    at = now();
    nextWork = at + 1000;
  }
  function tick() {
    if (pending) return pending;
    if (now() < nextWork) return;
    pending = cycle()
      .catch(() => {
        failures++;
        nextWork = now() + 15000;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }
  // Only active readers keep the single process-wide worker running.
  function wake() {
    until = now() + 120000;
    if (timer) return;
    function loop() {
      if (now() >= until) {
        timer = null;
        return;
      }
      tick();
      timer = setTimeout(loop, 1000);
      timer.unref();
    }
    loop();
  }
  return { snapshot, tick, wake, lookup: (key) => pool.get(key) };
}
