export const GRAMS = 31.1034768;
export const ounces = (route, quantity) =>
  route.unit === "g" ? quantity / GRAMS : quantity;
export const fresh = (at, now, ttl = 300000) =>
  Number.isFinite(at) && at <= now && now - at < ttl;
export const positive = (n) => Number.isFinite(n) && n > 0;
export const gap = (price, reference) => 100 * (price / reference - 1);
export function usable(r, now) {
  return (
    positive(r?.price) &&
    positive(r.rawPrice) &&
    r.price === r.rawPrice / ounces(r, 1) &&
    fresh(r.at, now) &&
    Number.isFinite(r.liquidity) &&
    r.liquidity >= 1000 &&
    positive(r.volume)
  );
}
export function liveSpot(ref, now) {
  return (
    ref?.state === "open" &&
    positive(ref.price) &&
    fresh(ref.at, now, 120000) &&
    ref.until > now
  );
}
export function premium(ref, price, at, now) {
  return liveSpot(ref, now) &&
    positive(price) &&
    fresh(at, now) &&
    Math.abs(at - ref.at) <= 120000
    ? gap(price, ref.price)
    : null;
}
export function opportunities(rows, ref, now, mode, minimum = 10000) {
  const eligible = rows.filter((r) => usable(r, now) && r.liquidity >= minimum);
  const matches = [];
  function add(a, b, value) {
    if (
      Number.isFinite(value) &&
      Math.abs(value) >= 0.005 &&
      Math.abs(value) <= 5 + 1e-10
    )
      matches.push({ a, b, value });
  }
  for (const a of eligible) {
    if (mode === "spot") add(a, null, premium(ref, a.price, a.at, now));
    else
      for (const b of eligible) {
        if (a.price >= b.price || Math.abs(a.at - b.at) > 120000) continue;
        if (
          mode === "issuer"
            ? a.product !== b.product
            : mode === "chain" && a.chain !== b.chain && a.product === b.product
        )
          add(a, b, gap(b.price, a.price));
      }
  }
  return matches.sort((x, y) => Math.abs(y.value) - Math.abs(x.value));
}
export function comparable(q, r, ref, amount, now) {
  if (
    !usable(r, now) ||
    r.liquidity < 10000 ||
    q?.key !== r.key ||
    q.amount !== amount ||
    !positive(q.oz) ||
    !positive(q.price) ||
    Math.abs((q.price * q.oz) / amount - 1) > 1e-9 ||
    !fresh(q.fetchedAt, now, 30000) ||
    !(q.expiresAt > now && q.expiresAt <= q.fetchedAt + 30000) ||
    Math.abs(q.fetchedAt - r.at) > 120000
  )
    return false;
  const spread = premium(ref, q.price, q.fetchedAt, now);
  return (
    ref?.state !== "conflict" &&
    Math.abs(gap(q.price, r.price)) <= 5 &&
    (spread === null || Math.abs(spread) <= 5) &&
    (q.impact == null || Math.abs(q.impact) <= 5)
  );
}
