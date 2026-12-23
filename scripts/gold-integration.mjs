import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { routes, products } from "../server/gold-registry.mjs";
import { usable, comparable, liveSpot } from "../src/gold-model.mjs";
import { sizes } from "../src/opportunity-model.mjs";
const url =
  (process.env.STOCKLENS_URL || "http://127.0.0.1:4173") + "/api/gold";
async function get(query = "") {
  const response = await fetch(url + query, {
    signal: AbortSignal.timeout(16000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
const start = Date.now();
let data = await get();
console.log("Initial response ms", Date.now() - start);
while (data.refreshing && Date.now() - start < 25000) {
  await delay(900);
  data = await get();
}
assert(!data.refreshing);
assert.deepEqual(data.products, products);
assert.equal(data.rows.length, routes.length);
for (const [i, row] of data.rows.entries()) {
  for (const [key, value] of Object.entries(routes[i]))
    assert.equal(row[key], value);
  if (row.price != null) assert(usable(row, data.serverAt));
}
const { ref, rows } = data;
console.log(
  "Eligible pools",
  rows.filter((r) => usable(r, data.serverAt)).length,
  "spot",
  ref.state,
);
assert(["open", "closed", "unavailable", "conflict"].includes(ref.state));
if (ref.state === "open") assert(liveSpot(ref, data.serverAt));
const r = rows.find((r) => r.key === "PAXG-Ethereum");
assert(usable(r, data.serverAt));
for (const amount of sizes) {
  const t = Date.now(),
    result = await get("?" + new URLSearchParams({ route: r.key, amount }));
  assert(result.offers.length, result.reason);
  for (const q of result.offers)
    assert(comparable(q, r, ref, amount, result.serverAt));
  console.log(
    r.key,
    amount,
    result.offers.length,
    "offers in",
    Date.now() - t,
    "ms",
  );
}
