import assert from "node:assert/strict";
import {
  rankGaps,
  keyFor,
  sizes,
  usablePool,
  validQuote,
} from "../src/opportunity-model.mjs";
const url =
  (process.env.STOCKLENS_URL || "http://127.0.0.1:4173") + "/api/opportunities";
async function get(params = {}) {
  const response = await fetch(url + "?" + new URLSearchParams(params), {
    signal: AbortSignal.timeout(25000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
const started = Date.now();
let data = await get();
const responseMs = Date.now() - started;
while ((data.warming || !data.rows.length) && Date.now() - started < 90000) {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  data = await get();
}
const shared = await get();
assert.ok(shared.at >= data.at);
assert.ok(data.monitored >= new Set(data.rows.map((r) => r.id)).size);
assert.ok(data.candidates >= data.monitored);
assert.equal(new Set(data.rows.map(keyFor)).size, data.rows.length);
assert.ok(data.rows.length > 0);
for (const r of data.rows) {
  assert.ok(usablePool(r, data.serverAt));
  assert.ok(data.panel.includes(r.ticker));
  assert.equal(r.price, r.rawPrice / r.sharesPerToken);
}
const counts = {};
for (const mode of ["listed", "close", "issuers", "chains"]) {
  const gaps = rankGaps(data.rows, mode, data.serverAt);
  counts[mode] = gaps.length;
  for (const { a, b, gap } of gaps) {
    assert.equal(a.id, b.id);
    assert.ok(Math.abs(gap) <= 5 + 1e-10);
    const expected =
      100 *
      (["listed", "close"].includes(mode)
        ? (a.price - b.price) / b.price
        : (b.price - a.price) / a.price);
    assert.ok(Math.abs(gap - expected) < 1e-8);
  }
}
console.log({
  responseMs,
  monitored: data.monitored,
  candidates: data.candidates,
  scanMs: Date.now() - started,
  scanned: data.scanned,
  pools: data.rows.length,
  counts,
});
const available = data.rows
  .filter((r) => r.canQuote)
  .sort((a, b) => b.liquidity - a.liquidity);
const route =
  available.find((r) => r.symbol === "TSLAx" && r.chain === "Solana") ||
  available[0];
assert.ok(route);
let returned = 0;
for (const amount of sizes) {
  const result = await get({ route: keyFor(route), amount });
  for (const q of result.quotes) {
    assert.ok(validQuote(q, route, amount, result.serverAt));
    assert.ok(
      Math.abs(q.tokenQuantity * q.sharesPerToken - q.equivalentShares) < 1e-8,
    );
    returned++;
  }
  console.log(
    route.symbol,
    route.chain,
    amount,
    result.quotes.length,
    "verified quotes",
  );
}
assert.ok(returned > 0, "No verified quotes returned by connected providers");
