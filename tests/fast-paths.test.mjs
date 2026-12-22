import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";
import { readQuoteStream } from "../src/market-stream.mjs";
import { createMarketFeed } from "../src/market-feed.mjs";
import { retainCatalogIdentities } from "../server/catalog.mjs";
import { scheduleQuoteJobs } from "../src/quote-support.mjs";

async function serve(t, options) {
  const app = createApp(options);
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    app.closeAllConnections();
    app.close();
  });
  return "http://127.0.0.1:" + app.address().port;
}
test(
  "quotes arrive before completion without a winner, expired rows are skipped and health stays responsive",
  { timeout: 5000 },
  async (t) => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    const row = {
      status: "quoted",
      id: "a",
      rankable: true,
      expiresAt: Date.now() + 10000,
    };
    const url = await serve(t, {
      compare: async (query, emit) => {
        emit({ ...row, id: "old", expiresAt: 1 });
        emit(row);
        await gate;
        return { rows: [row] };
      },
    });
    const response = await fetch(url + "/api/compare", {
      headers: { Accept: "application/x-ndjson" },
    });
    const seen = [];
    assert.equal((await fetch(url + "/api/health")).status, 200);
    const result = await readQuoteStream(response, (r) => {
      seen.push(r);
      release();
    });
    assert.deepEqual(seen, [{ ...row, rankable: false }]);
    assert.deepEqual(result.rows, [row]);
  },
);
test("interrupted comparisons cannot finalize", async () => {
  await assert.rejects(
    readQuoteStream(
      new Response("", { headers: { "Content-Type": "application/x-ndjson" } }),
      () => {},
    ),
    /interrupted/,
  );
});
test("catalog index preserves search, chains and ids, details stay available separately", async (t) => {
  const stock = {
    id: "test",
    ticker: "TEST",
    products: [
      {
        issuer: "issuer",
        symbol: "token",
        deployments: [{ chain: "Base", address: "contract" }],
      },
    ],
  };
  const url = await serve(t, {
    getCatalog: async () => ({ stocks: [stock], pendingProducts: [{}] }),
  });
  const get = async (view) =>
    (await fetch(url + "/api/catalog?view=" + view)).json();
  const index = await get("index");
  assert.equal(index.pendingProducts, undefined);
  assert.deepEqual(index.stocks[0].products[0], {
    issuer: "issuer",
    symbol: "token",
    deployments: [{ chain: "Base" }],
  });
  assert.deepEqual((await get("asset&id=test")).stock, stock);
  assert.deepEqual((await get("pending")).pendingProducts, [{}]);
});
test("saved observations precede network delivery, require matching identities and expire", async () => {
  const stock = { id: "s", rwaId: "x" },
    row = { ...stock, market: { price: 1 } };
  let now = Date.now();
  const saved = {
    rows: [row, { ...row, rwaId: "y" }],
    retrievedAt: new Date(now).toISOString(),
  };
  const events = [];
  const feed = createMarketFeed({
    now: () => now,
    storage: {
      getItem: (k) => (k.includes(":prices:") ? JSON.stringify(saved) : null),
    },
    fetcher: async () => {
      events.push("fetch");
      return Response.json(saved);
    },
  });
  const options = {
    stocks: [stock],
    onSnapshot: (s) => {
      assert.ok(s.stale);
      assert.deepEqual(s.rows, [row]);
      events.push("saved");
    },
  };
  await feed(1, options);
  now += 86400000;
  await feed(1, options);
  assert.deepEqual(events, ["saved", "fetch", "fetch"]);
});
test("identity index preserves conflicts and Solana case sensitivity", () => {
  const asset = (id, address, chain = "Base") => ({
    id,
    products: [
      { issuer: "issuer", symbol: id, deployments: [{ chain, address }] },
    ],
  });
  const current = [asset("a", "A"), asset("b", "a")];
  assert.deepEqual(
    retainCatalogIdentities([asset("old", "A")], current, true),
    current,
  );
  assert.equal(
    retainCatalogIdentities(
      [asset("old", "A", "Solana")],
      [asset("a", "a", "Solana")],
      true,
    ).length,
    2,
  );
});
test("priority does not remove unsupported or slower routes", () => {
  const jobs = scheduleQuoteJobs(
    [{ deployments: ["Other", "A", "B"].map((chain) => ({ chain })) }],
    { A: { usdc: "a" }, B: { usdc: "b" } },
    "all",
    (_, d) => Number(d.chain !== "A"),
  );
  assert.deepEqual(
    jobs.map((j) => j.deployment.chain),
    ["B", "A", "Other"],
  );
});

test("the compact catalog refreshes when native enrichment replaces products", async (t) => {
  const stock = { id: "test", products: [] };
  const catalog = { stocks: [stock] };
  const url = await serve(t, { getCatalog: async () => catalog });
  const read = async () =>
    (await (await fetch(url + "/api/catalog?view=index")).json()).stocks[0]
      .products;
  assert.deepEqual(await read(), []);
  stock.products = [
    {
      issuer: "issuer",
      symbol: "asset",
      deployments: [{ chain: "Base", address: "contract" }],
    },
  ];
  assert.equal((await read())[0].symbol, "asset");
});
test("indexed discovery preserves ambiguous normalized symbol matches", async () => {
  const { discoverProducts, mergeDiscovery } = await import(
    "../server/coingecko-identities.mjs"
  );
  const securities = ["a", "b"].map((id, i) => ({
    id,
    name: "Example Inc",
    symbol: i ? "EX.A" : "EX-A",
    asset_type: "stock",
  }));
  const products = discoverProducts(
    securities,
    [
      {
        name: "Example xStock",
        symbol: "EXAx",
        id: "example-xstock",
        platforms: { ethereum: "0x" + "a".repeat(40) },
      },
    ],
    new Date().toISOString(),
  );
  assert.deepEqual(
    products.map((s) => s.products.length),
    [0, 0],
  );
  const result = mergeDiscovery(products, [
    { ...products[0], id: "cg:c", rwaId: "c" },
  ]);
  assert.equal(result.length, 3);
});
