import { escape as e, external, number, compact, stamp } from "./views.mjs";
import { sizes } from "./opportunity-model.mjs";
import {
  GRAMS,
  positive,
  fresh,
  liveSpot,
  premium,
  usable,
  opportunities,
  comparable,
} from "./gold-model.mjs";

const money = (n) => (positive(n) ? "$" + number(n) : "—");
const pct = (n) =>
  Number.isFinite(n)
    ? `<span class="${n < 0 ? "au-minus" : n > 0 ? "au-plus" : ""}">${n > 0 ? "+" : ""}${number(n)}%</span>`
    : "—";
const network = (r) =>
  r.chain === "BinanceSmartChain" ? "BNB Chain" : r.chain;
const tag = (r) =>
  `<strong>${e(r.symbol)}</strong><small>${e(network(r))}${r.symbol === "XAUT0" ? " · bridged" : ""}</small>`;
const option = (v, label) => `<option value="${e(v)}">${e(label)}</option>`;
const modes = {
  spot: "Gold spot",
  issuer: "Across issuers",
  chain: "Across networks",
};
function table(labels, rows) {
  return `<table><thead><tr>${labels.map((l) => `<th>${l}</th>`).join("")}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((c, i) => `<td data-label="${labels[i]}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
const checkable = (r, t) =>
  usable(r, t) && fresh(r.at, t, 120000) && r.liquidity >= 10000;
function check(rows, t) {
  return `<button data-check-gold="${rows.map((r) => e(r.key)).join(",")}" ${rows.every((r) => checkable(r, t)) ? "" : "disabled"}>${rows.length === 2 ? "Check both" : "Check buy"}</button>`;
}
function terms(data) {
  return `<h2>Backing & redemption</h2><p>Issuer disclosures reviewed 23 Dec 2026. A swap does not guarantee access to physical redemption. Check current reports and restrictions with the issuer.</p>
 <div class="au-terms">${data.products
   .map(
     (
       p,
     ) => `<article><h3>${e(p.name)} · ${p.id}</h3><p>${e(p.issuer)} · ${p.id === "VNXAU" ? "1 gram" : "1 troy ounce"} per token</p>
 <h4>Backing & custody</h4><p>${e(p.backing)}</p><h4>Physical delivery & fees</h4><p>${e(p.redemption)}</p>
 <h4>Access & controls</h4><p>${e(p.controls)}</p>
 <div class="au-links">${external(p.terms, p.id === "VNXAU" ? "Issuer disclosure" : p.id === "XAUT" ? "Fees" : "Terms")}${external(p.reports, "Reserve evidence")}${p.extra?.map(([label, link]) => external(link, label)).join("") || ""}</div>
 <details><summary>Contracts & units</summary>${data.rows
   .filter((r) => r.product === p.id)
   .map(
     (r) =>
       `<p>${external(r.source, r.symbol + " · " + network(r))} · ${r.decimals} decimals<code>${e(r.address)}</code></p>`,
   )
   .join("")}</details></article>`,
   )
   .join("")}</div>`;
}
export function createGoldDesk() {
  const root = document.createElement("section");
  root.className = "gold-desk";
  const $ = (s) => root.querySelector(s);
  root.innerHTML = `<header class="op-heading"><div><h1></h1><p>Compare the gold behind each token and check what your USDC could buy.</p></div><button id="au-reload">↻ Refresh</button></header>
 <div id="au-summary"></div><div id="au-status" role="status"></div>
 <nav id="au-tabs" aria-label="Gold views"></nav>
 <div id="au-tools"><label>Buy amount · USDC<select id="au-amount">${sizes.map((n) => option(n, number(n, 0))).join("")}</select></label>
 <label id="au-net-label">Network<select id="au-net"><option value="">All networks</option></select></label>
 <label>Product<select id="au-product"><option value="">All products</option></select></label>
 <label id="au-side-label">Direction<select id="au-side"><option value="">All gaps</option><option value="discount">Discounts</option><option value="premium">Premiums</option></select></label>
 <button id="au-run">Compare buys</button></div>
 <div id="au-buys" tabindex="-1" hidden></div>
 <div id="au-market"></div><div id="au-terms" hidden></div>
 <details class="au-notes"><summary>Pricing, fees & coverage</summary>
 <p>One troy ounce equals 31.1034768 grams. VNXAU represents a gram. XAUT0 is grouped with XAUT and carries additional bridge risk. Each market shows the highest-liquidity qualifying DEX Screener pool found for its exact contract. Liquidity, volume and 24h changes refer to that pool. Market caps are omitted because cross-chain circulating supply has not been independently reconciled. Snapshot times show retrieval. They do not establish when the last trade occurred.</p>
 <p>Market rows require positive 24h volume, at least $1,000 liquidity and data under five minutes old. Gap rankings and buy checks require $10,000 liquidity. Comparisons must be within two minutes. Gaps over 5% are excluded from rankings.</p>
 <p>Gold API supplies indicative XAU/USD per troy ounce. Pyth supplies market hours. A recent Chainlink observation that differs by over 1% pauses spot comparisons. Missing or closed sessions and spot observations older than two minutes disable live premiums. No ETF shares are included.</p>
 <p>Buy checks assume USDC at $1, including Binance-Peg USDC on BNB Chain. Routes must match the verified contract and token decimals. Price deviations above 5% from the pool or synchronized spot, and reported impact above 5%, are excluded. Gas, approvals, bridging, resale and redemption costs are excluded. Verify eligibility and final amounts at the venue.</p>
 <div class="au-links">${external("https://gold-api.com/faqs", "Gold API")}${external("https://hermes.pyth.network/v2/price_feeds?query=XAU%2FUSD", "Market hours")}${external("https://etherscan.io/address/0x214eD9Da11D2fbe465a6fc601a91E62EbEc1a0D6", "Chainlink feed")}</div></details>`;
  $("#au-amount").value = "1000";
  let data,
    visible = false,
    gaps = false,
    mode = "markets",
    busy = false,
    clock = Date.now,
    interval,
    pollAt = 0,
    job,
    signature = "",
    failed = false;
  const amount = () => Number($("#au-amount").value);
  function clear() {
    job?.controller.abort();
    job = null;
    $("#au-buys").hidden = true;
    $("#au-buys").innerHTML = "";
  }
  function filtered() {
    return (data?.rows || []).filter(
      (r) =>
        (mode === "chain" ||
          !$("#au-net").value ||
          r.chain === $("#au-net").value) &&
        (!$("#au-product").value || r.product === $("#au-product").value),
    );
  }
  function render(force = false) {
    if (!visible) return;
    const t = clock(),
      ref = data?.ref,
      rows = data?.rows || [],
      live = liveSpot(ref, t),
      eligible = rows.filter((r) => usable(r, t));
    const options = filtered(),
      side = $("#au-side").value;
    const matches = gaps
      ? opportunities(mode === "issuer" ? rows : options, ref, t, mode).filter(
          (g) =>
            mode === "issuer"
              ? [g.a, g.b].some((r) => options.includes(r)) &&
                (!$("#au-net").value || g.a.chain === g.b.chain)
              : mode !== "spot" ||
                !side ||
                (side === "discount" ? g.value < 0 : g.value > 0),
        )
      : [];
    const inView = (
      gaps
        ? [...new Set(matches.flatMap((g) => [g.a, g.b]).filter(Boolean))]
        : options
    ).filter((r) => checkable(r, t));
    $("#au-run").dataset.keys = inView
      .sort((a, b) => b.liquidity - a.liquidity)
      .map((r) => r.key)
      .join(",");
    $("#au-run").disabled = !inView.length || !!job?.running;
    $("#au-net-label").hidden = mode === "chain";
    $("#au-side-label").hidden = mode !== "spot";
    $("#au-tools").hidden = mode === "terms";
    $("#au-market").hidden = mode === "terms";
    $("#au-terms").hidden = mode !== "terms";
    $("#au-status").textContent = failed
      ? "Refresh unavailable. Only unexpired observations are shown."
      : !data || data.refreshing
        ? "Checking spot and on-chain markets…"
        : !eligible.length
          ? "Pool data unavailable. Retrying automatically."
          : "";
    const sig = JSON.stringify([
      live,
      fresh(ref?.at, t),
      options.filter((r) => checkable(r, t)).map((r) => r.key),
      eligible.map((r) => r.key),
      inView.map((r) => r.key),
      ref?.state,
      job?.running,
    ]);
    if (!force && sig === signature) return;
    signature = sig;
    const state = live
      ? "Gold spot · USD"
      : ref?.state === "closed"
        ? "Gold market closed"
        : ref?.state === "conflict"
          ? "Reference conflict"
          : "Spot unavailable";
    const dated =
      ref?.state === "closed" &&
      positive(ref.price) &&
      fresh(ref.at, t, 300000);
    $("#au-summary").innerHTML =
      `<div><span>${state}</span><b>${live || dated ? money(ref.price) : "—"} <small>/ troy oz</small></b><small>${live || dated ? (dated ? "Last observed · " : "Gold API · ") + stamp(ref.at) : "Live premiums paused"}</small></div>
  <div><span>Gold per gram</span><b>${live || dated ? money(ref.price / GRAMS) : "—"}</b><small>31.1034768 g per troy oz</small></div>
  <div><span>Eligible pools</span><b>${eligible.length} <small>of ${rows.length} contracts</small></b><small>${new Set(eligible.map((r) => r.product)).size} products · ${new Set(eligible.map((r) => r.chain)).size} networks</small></div>`;
    $("#au-tabs").innerHTML =
      Object.entries(
        gaps
          ? modes
          : { markets: "Gold markets", terms: "Backing & redemption" },
      )
        .map(
          ([v, label]) =>
            `<button data-gold-tab="${v}" aria-pressed="${v === mode}">${label}</button>`,
        )
        .join("") +
      `<a href="${gaps ? "/?page=gold" : "/?page=opportunities&asset=gold"}">${gaps ? "Gold overview" : "Gold opportunities"} ↗</a>`;
    const target = $("#au-market");
    if (mode === "terms" || !data) {
      target.innerHTML = "";
      return;
    }
    if (!gaps) {
      target.innerHTML =
        `<p>Prices in USD per troy ounce, sorted by pool liquidity. Check a buy for an order-size estimate.</p>` +
        table(
          [
            "Market",
            "Price / oz",
            "Price / g",
            "vs spot",
            "24h",
            "Liquidity",
            "24h volume",
            "Observed",
            "Buy",
          ],
          options
            .sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))
            .map((r) =>
              usable(r, t)
                ? [
                    tag(r),
                    money(r.price) +
                      `<small>${money(r.rawPrice)} / token</small>`,
                    money(r.price / GRAMS),
                    pct(premium(ref, r.price, r.at, t)),
                    pct(r.change),
                    compact(r.liquidity),
                    compact(r.volume),
                    external(r.pool, stamp(r.at)),
                    check([r], t),
                  ]
                : [
                    tag(r),
                    "Unavailable",
                    "—",
                    "—",
                    "—",
                    "—",
                    "—",
                    "—",
                    check([r], t),
                  ],
            ),
        );
    } else {
      target.innerHTML =
        `<p>${matches.length} qualifying gaps · ${mode === "spot" ? "Pool price relative to spot. Negative values are discounts." : "Gap measures how much more the second pool charges per ounce than the first. Two buy quotes do not simulate a sale."}</p>` +
        (matches.length
          ? table(
              [
                "Market",
                "Pool / oz",
                "Compared with",
                "Price / oz",
                "Gap",
                "Buy",
              ],
              matches.map(({ a, b, value }) => [
                tag(a),
                external(a.pool, money(a.price)) +
                  `<small>${stamp(a.at)}</small>`,
                b ? tag(b) : "Gold spot",
                b
                  ? external(b.pool, money(b.price)) +
                    `<small>${stamp(b.at)}</small>`
                  : money(ref.price),
                pct(value),
                check(b ? [a, b] : [a], t),
              ]),
            )
          : `<p>Try a different filter or comparison. Markets without a recent reference can still be compared across issuers and networks.</p>`);
    }
  }
  function renderBuys() {
    if (!job || !visible) return;
    const t = clock(),
      el = $("#au-buys"),
      offers = [];
    const notes = [];
    for (const [key, result] of job.results) {
      const r = data.rows.find((row) => row.key === key);
      const offer = result.offers?.find((q) =>
        comparable(q, r, data.ref, amount(), t),
      );
      if (offer) offers.push({ ...offer, r });
      else
        notes.push(
          r.symbol +
            " · " +
            network(r) +
            " — " +
            (result.reason || "Expired or no longer comparable."),
        );
    }
    offers.sort((a, b) => a.price - b.price);
    const last = offers.at(-1);
    const label = job.running ? "Checking buys…" : "Indicative buys";
    const status = `${job.results.size} of ${job.keys.length} checked · ${offers.length} comparable now`;
    const key = JSON.stringify([
      status,
      label,
      offers.map((q) => [
        q.key,
        q.price,
        premium(data.ref, q.price, q.fetchedAt, t),
      ]),
      notes,
    ]);
    if (job.display === key) {
      el.querySelectorAll("[data-expiry]").forEach((node) => {
        node.textContent =
          Math.ceil((Number(node.dataset.expiry) - t) / 1000) + "s";
      });
      return;
    }
    job.display = key;
    el.hidden = false;
    el.innerHTML =
      `<header><h2>${label} · ${number(amount(), 0)} USDC</h2><button id="au-dismiss">Close</button></header><p role="status">${status}</p>
   <p>Lowest current quote returned per contract, before gas. ${!job.running && offers.length > 1 ? `The same budget buys ${number((offers[0].oz - last.oz) * GRAMS, 5)} g more on the first route than the last.` : ""} Confirm the final price at the venue.</p>` +
      (offers.length
        ? table(
            [
              "Market",
              "Gold received",
              "USDC / oz",
              "vs spot",
              "Gas est.",
              "Impact",
              "Expires",
              "Venue",
            ],
            offers.map((q) => [
              tag(q.r),
              `<strong>${number(q.oz * GRAMS, 5)} g</strong><small>${number(q.oz, 7)} oz · ${number(q.tokens, 7)} ${q.r.symbol}</small>`,
              number(q.price),
              pct(premium(data.ref, q.price, q.fetchedAt, t)),
              Number.isFinite(q.gas) && q.gas >= 0
                ? q.gas < 0.01
                  ? "<$0.01"
                  : money(q.gas)
                : "Unknown",
              pct(q.impact),
              `<span data-expiry="${q.expiresAt}">${Math.ceil((q.expiresAt - t) / 1000)}s</span>`,
              external(q.url, q.provider),
            ]),
          )
        : "") +
      `<p>${notes.map(e).join(" · ")}</p>`;
  }
  async function compare(keys) {
    clear();
    const current = (job = {
      keys,
      controller: new AbortController(),
      results: new Map(),
      running: true,
    });
    const todo = [...keys],
      budget = amount();
    render(true);
    renderBuys();
    $("#au-buys").focus({ preventScroll: true });
    $("#au-buys").scrollIntoView({ block: "nearest" });
    async function work() {
      while (todo.length && job === current) {
        const key = todo.shift();
        let result;
        try {
          const response = await fetch(
            "/api/gold?" + new URLSearchParams({ route: key, amount: budget }),
            {
              signal: AbortSignal.any([
                current.controller.signal,
                AbortSignal.timeout(13000),
              ]),
            },
          );
          result = await response.json();
          if (!response.ok) result = { reason: result.error || "Unavailable." };
        } catch {
          result = { reason: "Source unavailable." };
        }
        if (job !== current) return;
        if (Number.isFinite(result.serverAt) && result.serverAt > clock()) {
          const mono = performance.now(),
            received = Date.now();
          clock = () =>
            result.serverAt +
            Math.max(Date.now() - received, performance.now() - mono);
        }
        current.results.set(key, result);
        renderBuys();
      }
    }
    await Promise.all([work(), work()]);
    if (job === current) {
      job.running = false;
      render(true);
      renderBuys();
    }
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    $("#au-reload").disabled = true;
    const start = performance.now();
    try {
      const response = await fetch("/api/gold", {
        signal: AbortSignal.timeout(8500),
      });
      if (!response.ok) throw Error();
      const body = await response.json();
      if (!data) {
        $("#au-net").innerHTML += [
          ...new Map(body.rows.map((r) => [r.chain, network(r)])),
        ]
          .map(([k, v]) => option(k, v))
          .join("");
        $("#au-product").innerHTML += body.products
          .map((p) => option(p.id, p.id))
          .join("");
        $("#au-terms").innerHTML = terms(body);
      }
      data = body;
      failed = false;
      const received = Date.now(),
        mono = performance.now(),
        base = body.serverAt + (mono - start);
      clock = () =>
        base + Math.max(Date.now() - received, performance.now() - mono);
    } catch {
      failed = true;
    } finally {
      pollAt = Date.now() + (failed ? 15000 : data.refreshing ? 1400 : 20000);
      busy = false;
      $("#au-reload").disabled = false;
      render(true);
      renderBuys();
    }
  }
  root.addEventListener("change", () => {
    clear();
    render(true);
  });
  root.addEventListener("click", (event) => {
    const btn = event.target.closest("button");
    if (!btn) return;
    if (btn.id === "au-reload") return refresh();
    if (btn.id === "au-dismiss") {
      clear();
      render(true);
      return;
    }
    if (btn.dataset.goldTab) {
      clear();
      mode = btn.dataset.goldTab;
      render(true);
      return;
    }
    if (btn.dataset.checkGold) return compare(btn.dataset.checkGold.split(","));
    if (btn.id === "au-run") return compare(btn.dataset.keys.split(","));
  });
  function tick() {
    if (!visible || document.hidden) return;
    if (Date.now() >= pollAt) refresh();
    render();
    renderBuys();
  }
  document.addEventListener("visibilitychange", tick);
  return {
    show(host, op) {
      if (visible && root.parentNode === host) return;
      visible = true;
      gaps = op;
      mode = op ? "spot" : "markets";
      clear();
      host.replaceChildren(root);
      $("h1").textContent = gaps ? "Gold opportunities" : "Tokenized gold";
      render(true);
      tick();
      clearInterval(interval);
      interval = setInterval(tick, 1000);
    },
    hide() {
      visible = false;
      clearInterval(interval);
      clear();
    },
  };
}
