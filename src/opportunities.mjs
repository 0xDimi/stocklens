import {
  escape as e,
  external,
  number,
  compact,
  stamp,
  provider,
} from "./views.mjs";
import { stockLogo } from "./brands.mjs";
import {
  sizes,
  keyFor,
  checkedBuys,
  rankGaps,
  referenceMode,
  usablePool,
} from "./opportunity-model.mjs";
const modes = {
  listed: "Live reference",
  close: "Last close",
  issuers: "Across issuers",
  chains: "Across chains",
};
const money = (n) => "$" + number(n, 3);
const percent = (n) =>
  Math.abs(n) < 0.005 ? "0.00%" : (n > 0 ? "+" : "") + number(n) + "%";
const network = (r) =>
  r.chain === "BinanceSmartChain" ? "BNB Chain" : r.chain;
const pairMode = (mode) => ["issuers", "chains"].includes(mode);
const route = (r) =>
  `<strong>${e(r.symbol)}</strong><small>${e(provider(r).name)} · ${e(network(r))}</small>`;
const option = (value, label) =>
  `<option value="${e(value)}">${e(label)}</option>`;
const proof = (r) =>
  `<div><b>${e(r.symbol)} · ${e(network(r))}</b> · ${external(r.source, "Pool")} · ${external(r.conversionSource, "Conversion")}<br>${stamp(r.at)} · ${compact(r.liquidity)} liquidity · $${number(r.rawPrice, 5)} per token ÷ ${e(r.sharesPerToken)} shares per token<code>${e(r.address)}</code></div>`;
const compare = (r, amount) =>
  `<a href="/stock/${encodeURIComponent(r.id)}?${e(new URLSearchParams({ view: "quotes", amount, chain: r.chain, issuer: r.issuer }))}">Compare ${e(r.symbol)} ↗</a>`;
export function createOpportunities(root) {
  const $ = (s) => root.querySelector(s);
  root.innerHTML = `<header class="op-heading"><div><h1>Opportunities</h1><p>Find price gaps per equivalent share, then check a buy quote for your budget.</p></div><button id="op-refresh">↻ Refresh scan</button></header>
 <nav class="op-tabs" aria-label="Price comparison">${Object.entries(modes)
   .map(([m, label]) => `<button data-mode="${m}">${label}</button>`)
   .join("")}</nav>
 <div class="op-filters">
 <label>Buy check · USDC<select id="op-size">${sizes.map((n) => option(n, number(n, 0))).join("")}</select></label>
 <label>Direction<select id="op-side"><option value="all">All gaps</option><option value="discount">Discounts</option><option value="premium">Premiums</option></select></label>
 <label>Network<select id="op-chain"></select></label>
 <label>Issuer<select id="op-issuer"></select></label>
 <label>Pool liquidity<select id="op-depth"><option value="1000">$1k+</option><option selected value="10000">$10k+</option><option value="100000">$100k+</option><option value="1000000">$1m+</option></select></label>
 <label>Snapshot age<select id="op-age"><option value="300000">Under 5 min</option><option value="120000">Under 2 min</option><option value="60000">Under 1 min</option></select></label>
 <label>Sort by<select id="op-sort"><option value="gap">Largest gap</option><option value="liquidity">Liquidity</option><option value="asset">Ticker</option></select></label>
 </div>
 <div class="op-meta"><span id="op-count"></span><span id="op-time"></span></div>
 <div class="op-meta"><p id="op-basis"></p><button id="op-batch" hidden></button></div><div id="op-buys" hidden></div><p id="op-status" role="status"></p><div id="op-results"></div>
 <details class="op-notes"><summary>Coverage &amp; methodology</summary><p id="op-universe"></p>
 <p>Each row uses the highest-liquidity eligible DEX Screener pool found for that contract on that network. Pool timestamps show retrieval, not last trade. We require positive 24-hour volume, a verified share conversion and at least $1,000 in reported pool liquidity. Wrapped products, reported halts and ambiguous non-unit Solana conversions are excluded.</p>
 <p>Live comparisons require a real-time USD price during the U.S. session, less than five minutes old and within two minutes of the pool snapshot. Last-close comparisons require a recently retrieved closed-session reference no more than seven days old. Other sessions are excluded. Gaps rounding to zero are hidden.</p>
 <p>Order size affects buy checks only. Quotes assume USDC at $1 on the selected network, including Binance-Peg USDC on BNB Chain. Gas, approvals, bridging and exit costs are excluded. Quotes are indicative. Confirm restrictions and final pricing at the venue.</p></details>`;
  $("#op-size").value = "1000";
  let data,
    mode = "listed",
    visible = false,
    loading = false,
    pollAt = 0,
    clock = () => Date.now(),
    timer,
    selected = "",
    sequence = 0,
    controller,
    gaps = [],
    signature = "",
    lastCheck = null,
    chosen = false;
  const amount = () => Number($("#op-size").value);
  let batch = null;
  function clearCheck() {
    sequence++;
    controller?.abort();
    lastCheck = null;
    selected = "";
    batch = null;
    $("#op-buys").hidden = true;
    $("#op-batch").disabled = false;
  }
  function filters() {
    return {
      network: $("#op-chain").value,
      issuer: $("#op-issuer").value,
      minimum: Number($("#op-depth").value),
      side: $("#op-side").value,
      age: Number($("#op-age").value),
      sort: $("#op-sort").value,
    };
  }
  const gapKey = (g) => keyFor(g.a) + (pairMode(g.mode) ? keyFor(g.b) : g.mode);
  function detail(g) {
    const pair = pairMode(g.mode);
    return `<div class="op-detail"><div>${proof(g.a)}${pair ? proof(g.b) : `<p>${external(g.b.priceSource, "Nasdaq")} · ${e(g.b.priceSession)} · ${g.b.priceDate ? e(g.b.priceDate) : stamp(g.b.at)}</p>`}</div><div><div id="op-check" role="status"></div><div class="op-links">${compare(g.a, amount())}${pair ? compare(g.b, amount()) : ""}</div></div></div>`;
  }
  function render(force = false) {
    const pair = pairMode(mode),
      now = clock();
    const f = filters();
    let outliers = 0;
    const lists = Object.fromEntries(
      Object.keys(modes).map((m) => [
        m,
        rankGaps(data?.rows || [], m, now, {
          ...f,
          onOutlier: () => {
            if (m === mode) outliers++;
          },
          side: pairMode(m) ? "all" : f.side,
          issuer: m === "issuers" ? "" : f.issuer,
          network: m === "chains" ? "" : f.network,
        }),
      ]),
    );
    gaps = lists[mode];
    const eligible = (data?.rows || []).filter((r) => usablePool(r, now));
    const covered = new Map(eligible.map((r) => [r.id, r.ticker]));
    const synchronized = new Set(
      eligible
        .filter((r) => referenceMode(r.reference, r.at, now))
        .map((r) => r.id),
    );
    const next = JSON.stringify([
      Object.values(lists).map((list) => list.map(gapKey)),
      outliers,
      [...covered],
      [...synchronized],
    ]);
    if (!force && signature === next) return;
    signature = next;
    if (selected) {
      const current = gaps.find((g) => gapKey(g) === selected);
      if (!current) clearCheck();
      else if (lastCheck?.g) lastCheck.g = current;
    }
    root.querySelectorAll("[data-mode]").forEach((b) => {
      b.setAttribute("aria-pressed", b.dataset.mode === mode);
      b.textContent =
        modes[b.dataset.mode] + " · " + lists[b.dataset.mode].length;
    });
    $("#op-side").parentElement.hidden = pair;
    $("#op-chain").parentElement.hidden = mode === "chains";
    $("#op-issuer").parentElement.hidden = mode === "issuers";
    const count = topRows().length;
    $("#op-batch").hidden = !count || mode !== "listed";
    $("#op-batch").textContent =
      "Check first " + count + " · $" + number(amount(), 0);
    $("#op-count").textContent = data
      ? `${gaps.length} gaps · ${new Set(gaps.map((g) => g.a.id)).size} assets shown${outliers ? " · " + outliers + " above 5% excluded" : ""}`
      : "";
    if (data) {
      const stocks = new Set(
        eligible.filter((r) => r.category === "Stock").map((r) => r.id),
      ).size;
      const etfs = new Set(
        eligible.filter((r) => r.category === "ETF").map((r) => r.id),
      ).size;
      const noRef = [...covered]
        .filter(([id]) => !synchronized.has(id))
        .map(([, ticker]) => ticker);
      $("#op-universe").textContent =
        `${data.scanned} of ${data.candidates} catalog candidates checked since startup. Current pools include ${stocks} stocks and ${etfs} ETFs. Discovery runs in batches while the page is in use. Eligible pools refresh automatically. Gaps above 5% in either direction are excluded from rankings. ` +
        (noRef.length
          ? "No comparable Nasdaq reference for " +
            noRef.sort().join(", ") +
            "."
          : "");
    }
    $("#op-time").textContent = data
      ? Math.max(data.monitored, covered.size) +
        " monitored · " +
        covered.size +
        " with pools · " +
        synchronized.size +
        " with references" +
        (data.at ? " · " + stamp(data.at) : "")
      : "";
    $("#op-basis").textContent = pair
      ? "Higher pool price relative to the lower one, within two minutes. These are observations, not tradable spreads."
      : mode === "close"
        ? "Pool price versus the last listed close. Nasdaq reported a closed session. The reference may be days old."
        : "Negative gaps mean the pool price is below Nasdaq. A buy quote can differ from the observed pool price.";
    $("#op-results").innerHTML = !data
      ? ""
      : !gaps.length && data.warming
        ? ""
        : !gaps.length
          ? `<p class="op-empty">No qualifying gaps in this view. Check the reference session, refresh the scan or adjust the filters.</p>`
          : `<table><thead><tr><th>Asset</th><th>${pair ? "Lower pool" : "Token"}</th><th>Pool / share</th><th>${pair ? "Higher pool" : mode === "close" ? "Last close" : "Nasdaq"}</th><th>Gap</th><th>${pair ? "Lower pool liquidity" : "Liquidity"}</th><th>Snapshot</th><th>Buy check</th></tr></thead><tbody>${gaps
              .map((g, i) => {
                const { a, b, gap } = g,
                  open = selected === gapKey(g);
                return `<tr class="op-row"><td><a class="op-asset" href="/stock/${encodeURIComponent(a.id)}">${stockLogo(a)}${e(a.ticker)}</a></td><td>${route(a)}</td><td data-field="Pool / share">${money(a.price)}</td><td data-field="${pair ? "Higher" : mode === "close" ? "Close" : "Nasdaq"}">${money(b.price)}<small>${pair ? e(b.symbol) + " · " + e(network(b)) : b.priceDate ? e(b.priceDate) : stamp(b.at)}</small></td>
 <td class="op-gap ${pair ? "" : gap < 0 ? "below" : "above"}">${pair ? number(gap) + "%" : percent(gap)}<small>${pair ? "Difference" : gap < 0 ? "Discount" : "Premium"}</small></td>
 <td data-field="Liquidity">${compact(a.liquidity)}</td><td data-field="Observed">${stamp(a.at)}</td><td><button data-check="${i}" aria-expanded="${open}">${open ? "Close" : a.canQuote && (!pair || b.canQuote) ? "Check $" + number(amount(), 0) : "Details"}</button></td></tr>${open ? `<tr><td colspan="8">${detail(g)}</td></tr>` : ""}`;
              })
              .join("")}</tbody></table>`;
    if (selected) showCheck();
  }
  function showCheck() {
    const el = $("#op-check");
    if (!el) return;
    if (!lastCheck) {
      el.textContent = "Checking indicative buy prices…";
      return;
    }
    if (lastCheck.error) {
      el.textContent = lastCheck.error;
      return;
    }
    const { quotes, g } = lastCheck;
    const now = clock();
    const valid = quotes.map((list) => list.filter((q) => q.expiresAt > now));
    const pair = pairMode(g.mode);
    const a = valid[0][0],
      b = pair ? valid[1][0] : g.b;
    let basis = "";
    if (a && b && (pair || referenceMode(b, a.fetchedAt, now) === g.mode)) {
      const gap =
        (a.effectivePrice / (pair ? b.effectivePrice : b.price) - 1) * 100;
      basis = `<b>${percent(gap)} · ${e(g.a.symbol)} ${e(network(g.a))} buy vs ${pair ? e(g.b.symbol) + " " + e(network(g.b)) + " buy" : g.mode === "close" ? "last close" : "Nasdaq"}</b>`;
    }
    el.innerHTML =
      basis +
      valid
        .map((list, i) => {
          const q = list[0],
            r = i ? g.b : g.a;
          return `<p>${e(r.symbol)} · ${e(network(r))}<br>${q ? `<strong>${money(q.effectivePrice)} / share</strong> · ${e(q.quoteProvider)} · ${number(q.equivalentShares, 5)} shares · ${Number.isFinite(q.networkFeeUsd) ? "estimated gas $" + number(q.networkFeeUsd, 4) : "gas unknown"} · ${Math.ceil((q.expiresAt - now) / 1000)}s left${q.priceImpactPct > 5 ? " · High price impact" : ""}` : quotes[i].length ? "Quote expired. Reopen to check again." : "No verified share quote returned."}</p>`;
        })
        .join("") +
      `<small>Lowest current indicative buy returned per contract for ${number(amount(), 0)} USDC, before gas. No sale simulated.</small>`;
  }
  async function fetchQuotes(r) {
    const response = await fetch(
      "/api/opportunities?" +
        new URLSearchParams({ route: keyFor(r), amount: amount() }),
      {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(20000),
        ]),
      },
    );
    const body = await response.json();
    if (!response.ok) throw Error(body.error || "Quote unavailable.");
    return body.quotes;
  }
  function topRows() {
    return gaps.filter((g) => g.a.canQuote).slice(0, 3);
  }
  function showBuys() {
    if (!batch) return;
    const list = checkedBuys(
      batch.items.flatMap((item) => {
        const current = gaps.find((g) => keyFor(g.a) === keyFor(item.a));
        return current ? [{ ...current, quotes: item.quotes }] : [];
      }),
      amount(),
      clock(),
    );
    const el = $("#op-buys");
    el.hidden = false;
    el.innerHTML = `<b>Buy checks · ${number(amount(), 0)} USDC before gas</b><span>${batch.done} of ${batch.total} checked · ${list.length} comparable now</span>
 ${list.map(({ a, b, q, gap }) => `<div><strong>${e(a.symbol)} · ${e(network(a))}</strong> ${money(q.effectivePrice)} / share vs ${money(b.price)} Nasdaq <b>${percent(gap)}</b> <span>${e(q.quoteProvider)} · ${Math.max(0, Math.ceil((q.expiresAt - clock()) / 1000))}s left</span> ${compare(a, amount())}</div>`).join("")}
 <small>Sorted by indicative buy premium, lowest first. Missing, expired or unsynchronized quotes, price impact over 5% and absolute gaps over 5% stay out of this list. Check individual rows for details.</small>`;
  }
  async function checkBatch() {
    clearCheck();
    render(true);
    const todo = topRows();
    batch = { total: todo.length, done: 0, items: [] };
    controller = new AbortController();
    const id = sequence;
    $("#op-batch").disabled = true;
    showBuys();
    async function work() {
      while (todo.length && id === sequence) {
        const { a, b } = todo.shift();
        const quotes = await fetchQuotes(a).catch(() => []);
        if (id !== sequence) return;
        batch.items.push({ a, b, quotes });
        batch.done++;
        showBuys();
      }
    }
    await Promise.all([work(), work()]);
    if (id === sequence) $("#op-batch").disabled = false;
  }
  async function check(g) {
    const open = selected === gapKey(g);
    clearCheck();
    if (open) return render(true);
    selected = gapKey(g);
    render(true);
    const rows = pairMode(mode) ? [g.a, g.b] : [g.a];
    if (rows.some((r) => !r.canQuote)) {
      lastCheck = { error: "Buy checks unavailable on this network." };
      return showCheck();
    }
    controller = new AbortController();
    const id = sequence;
    try {
      const quotes = await Promise.all(rows.map(fetchQuotes));
      if (id !== sequence) return;
      lastCheck = {
        quotes,
        g: gaps.find((row) => gapKey(row) === selected) ?? g,
      };
    } catch (err) {
      if (id !== sequence) return;
      lastCheck = { error: err.message };
    }
    showCheck();
  }
  async function scan(auto = false) {
    if (loading) return;
    loading = true;
    $("#op-refresh").disabled = true;
    if (!auto)
      $("#op-status").textContent =
        "Checking pools, share conversions and Nasdaq references…";
    try {
      const response = await fetch("/api/opportunities", {
        signal: AbortSignal.timeout(21000),
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error);
      if (!auto) clearCheck();
      data = body;
      const received = Date.now(),
        mono = performance.now();
      const serverTime = Math.max(data.serverAt, received);
      clock = () =>
        serverTime + Math.max(Date.now() - received, performance.now() - mono);
      for (const [selector, field, label, text] of [
        ["#op-chain", "chain", "All networks", network],
        ["#op-issuer", "issuer", "All issuers", (r) => provider(r).name],
      ]) {
        const select = $(selector),
          prior = select.value;
        select.innerHTML =
          option("", label) +
          [...new Map(data.rows.map((r) => [r[field], text(r)]))]
            .map(([k, v]) => option(k, v))
            .join("");
        if (prior && ![...select.options].some((o) => o.value === prior))
          select.add(new Option(prior, prior));
        select.value = prior;
      }
      if (!chosen && !selected && !batch)
        mode =
          ["listed", "close", "issuers", "chains"].find(
            (m) => rankGaps(data.rows, m, clock(), filters()).length,
          ) || "listed";
      $("#op-status").textContent = data.delayed
        ? "Some sources are unavailable. Retrying automatically."
        : data.warming
          ? "Scanning eligible contracts and checking references…"
          : data.rows.length
            ? ""
            : "No verified pool prices available. Retry in a minute.";
    } catch {
      $("#op-status").textContent = "Scan unavailable. Retry shortly.";
    } finally {
      pollAt =
        Date.now() +
        (data?.delayed
          ? 15000
          : data?.warming
            ? data.rows.length
              ? 5000
              : 1500
            : 20000);
      loading = false;
      $("#op-refresh").disabled = false;
      render(true);
      showBuys();
    }
  }
  root.addEventListener("change", () => {
    if (data?.rows.length) chosen = true;
    clearCheck();
    render(true);
  });
  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "op-batch") return checkBatch();
    if (button.id === "op-refresh") return scan();
    if (button.dataset.mode) {
      chosen = true;
      mode = button.dataset.mode;
      clearCheck();
      $("#op-issuer").value = "";
      $("#op-chain").value = "";
      $("#op-side").value = "all";
      render(true);
    }
    if (button.dataset.check !== undefined)
      check(gaps[Number(button.dataset.check)]);
  });
  document.addEventListener("visibilitychange", () => {
    if (visible && !document.hidden) {
      render(true);
      showBuys();
    }
  });
  return {
    show() {
      if (visible) return;
      visible = true;
      render(true);
      if (!data || Date.now() >= pollAt) scan();
      timer = setInterval(() => {
        if (document.hidden) return;
        if (Date.now() >= pollAt) scan(true);
        render();
        showCheck();
        showBuys();
      }, 1000);
    },
    hide() {
      visible = false;
      clearInterval(timer);
      clearCheck();
    },
  };
}
