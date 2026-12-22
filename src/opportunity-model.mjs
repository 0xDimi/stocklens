// Spot prices have already been divided by the verified share multiplier.
export const sizes = [100, 1000, 5000, 10000];
export const keyFor = (r) =>
  JSON.stringify([r.id, r.issuer, r.chain, r.address]);
const positive = (n) => Number.isFinite(n) && n > 0;
const recent = (at, now, limit) =>
  Number.isFinite(at) && at <= now && now - at < limit;
export function usablePool(r, now) {
  return (
    r?.conversionVerified === true &&
    r.currency === "USD" &&
    !r.retained &&
    !r.stale &&
    positive(r.price) &&
    positive(r.rawPrice) &&
    positive(r.sharesPerToken) &&
    Math.abs(r.rawPrice / r.sharesPerToken / r.price - 1) < 1e-8 &&
    !!r.conversionSource &&
    !!r.source &&
    !!r.address &&
    !!r.issuer &&
    Number.isFinite(r.liquidity) &&
    r.liquidity >= 1000 &&
    recent(r.at, now, 300000) &&
    (r.conversionValidUntil == null || r.conversionValidUntil > now)
  );
}
export function referenceMode(ref, at, now) {
  if (
    !positive(ref?.price) ||
    ref.currency !== "USD" ||
    ref.priceStale ||
    ref.stale ||
    !recent(Date.parse(ref.priceRetrievedAt), now, 300000) ||
    !ref.priceSource
  )
    return null;
  if (ref.priceSession === "Closed" && recent(ref.at, now, 7 * 86400000))
    return "close";
  if (
    ["U.S. Trading Session", "Open"].includes(ref.priceSession) &&
    ref.isRealTime === true &&
    !ref.priceDate &&
    recent(ref.at, now, 300000) &&
    Math.abs(at - ref.at) <= 120000
  )
    return "listed";
  return null;
}
export function rankGaps(
  rows,
  mode,
  now,
  {
    network = "",
    issuer = "",
    minimum = 10000,
    age = 300000,
    side = "all",
    sort = "gap",
    onOutlier = () => {},
  } = {},
) {
  const pools = rows.filter(
    (r) =>
      usablePool(r, now) &&
      now - r.at < age &&
      r.liquidity >= minimum &&
      (!network || network === r.chain) &&
      (!issuer || issuer === r.issuer),
  );
  const gaps = [];
  const byId = new Map();
  for (const row of pools) {
    if (!byId.has(row.id)) byId.set(row.id, []);
    byId.get(row.id).push(row);
  }
  for (const a of pools) {
    if (mode === "listed" || mode === "close") {
      const b = a.reference;
      if (b?.id !== a.id || referenceMode(b, a.at, now) !== mode) continue;
      const gap = 100 * (a.price / b.price - 1);
      if (
        !Number.isFinite(gap) ||
        Math.abs(gap) < 0.005 ||
        (side === "discount" && gap >= 0) ||
        (side === "premium" && gap <= 0)
      )
        continue;
      if (Math.abs(gap) > 5 + 1e-10) onOutlier();
      else gaps.push({ a, b, gap, mode });
    } else {
      for (const b of byId.get(a.id)) {
        if (
          a.id !== b.id ||
          a.price >= b.price ||
          Math.abs(a.at - b.at) > 120000
        )
          continue;
        if (
          mode === "issuers"
            ? a.issuer === b.issuer
            : mode !== "chains" ||
              a.chain === b.chain ||
              a.issuer !== b.issuer ||
              a.symbol !== b.symbol
        )
          continue;
        const gap = 100 * (b.price / a.price - 1);
        if (!Number.isFinite(gap) || gap < 0.005) continue;
        if (Math.abs(gap) > 5 + 1e-10) onOutlier();
        else gaps.push({ a, b, gap, mode });
      }
    }
  }
  return gaps.sort((x, y) =>
    sort === "liquidity"
      ? y.a.liquidity - x.a.liquidity
      : sort === "asset"
        ? x.a.ticker.localeCompare(y.a.ticker)
        : Math.abs(y.gap) - Math.abs(x.gap),
  );
}
export function validQuote(q, row, amount, now) {
  return (
    q?.status === "quoted" &&
    q.issuer === row.issuer &&
    q.chain === row.chain &&
    q.address === row.address &&
    q.symbol === row.symbol &&
    q.inputQuantity === amount &&
    q.conversionSource &&
    positive(q.tokenQuantity) &&
    Math.abs((q.tokenQuantity * q.sharesPerToken) / q.equivalentShares - 1) <
      1e-8 &&
    positive(q.sharesPerToken) &&
    positive(q.equivalentShares) &&
    positive(q.effectivePrice) &&
    Math.abs((q.effectivePrice * q.equivalentShares) / amount - 1) < 1e-8 &&
    recent(q.fetchedAt, now, 30000) &&
    Number.isFinite(q.expiresAt) &&
    q.expiresAt > now &&
    q.expiresAt <= q.fetchedAt + 30000
  );
}

// Compare like-for-like buys only against their own synchronized listed reference.
export function checkedBuys(items, amount, now) {
  return items
    .flatMap(({ a, b, quotes }) => {
      if (
        !usablePool(a, now) ||
        b?.id !== a.id ||
        referenceMode(b, a.at, now) !== "listed"
      )
        return [];
      const q = quotes.find(
        (q) =>
          validQuote(q, a, amount, now) &&
          referenceMode(b, q.fetchedAt, now) === "listed" &&
          !(q.priceImpactPct > 5),
      );
      if (!q) return [];
      const gap = 100 * (q.effectivePrice / b.price - 1);
      return Math.abs(gap) <= 5 ? [{ a, b, q, gap }] : [];
    })
    .sort((a, b) => a.gap - b.gap);
}
