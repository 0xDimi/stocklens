import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const decompress = promisify(gunzip);
export const catalogSchema = 1;
export const defaultSeedPath = new URL(
  "./data/catalog-seed.json.gz",
  import.meta.url,
);
export function validSnapshot(value) {
  return (
    value?.schemaVersion === catalogSchema &&
    value.sources &&
    typeof value.sources === "object" &&
    (!value.catalog || Array.isArray(value.catalog.stocks))
  );
}
// Catalog snapshots are plain JSON. Serialize the large registry and issuer
// arrays incrementally so checksum verification and atomic refresh don't each
// allocate a full UTF-16 catalog string plus another full UTF-8 copy.
function* pieces(value, depth = 0) {
  if (Array.isArray(value) && value.length > 64) {
    yield "[";
    for (let i = 0; i < value.length; i += 64) {
      if (i) yield ",";
      yield JSON.stringify(value.slice(i, i + 64)).slice(1, -1);
    }
    yield "]";
  } else if (
    depth < 4 &&
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    typeof value.toJSON !== "function"
  ) {
    yield "{";
    let first = true;
    for (const [key, child] of Object.entries(value)) {
      if (
        child === undefined ||
        typeof child === "function" ||
        typeof child === "symbol"
      )
        continue;
      if (!first) yield ",";
      first = false;
      yield JSON.stringify(key) + ":";
      yield* pieces(child, depth + 1);
    }
    yield "}";
  } else yield JSON.stringify(value);
}
function* chunks(snapshot) {
  let buffer = "";
  for (const part of pieces(snapshot)) {
    buffer += part;
    if (buffer.length >= 131072) {
      yield buffer;
      buffer = "";
    }
  }
  if (buffer) yield buffer;
}
// Discovery starts after the main catalog. Keep only the small, validated
// discovery state so a fresh worker doesn't decode the entire seed twice.
// Each caller gets its own copy because discovery mutates request accounting.
let discoverySeed;
export async function readDiscoverySeed(path) {
  if (path === defaultSeedPath && discoverySeed !== undefined)
    return JSON.parse(discoverySeed);
  return (await readSnapshot(path, { seed: true }))?.sources?.coingecko?.value
    ?.discoveryState;
}
export async function readSnapshot(path, { seed = false } = {}) {
  if (!path) return null;
  try {
    const bytes = await readFile(path);
    const value = JSON.parse(
      seed
        ? (await decompress(bytes)).toString("utf8")
        : bytes.toString("utf8"),
    );
    if (seed) {
      if (!validSnapshot(value.snapshot)) return null;
      const hash = createHash("sha256");
      for (const chunk of chunks(value.snapshot)) hash.update(chunk);
      if (value.sha256 !== hash.digest("hex")) return null;
      if (path === defaultSeedPath)
        discoverySeed = JSON.stringify(
          value.snapshot.sources.coingecko?.value?.discoveryState ?? null,
        );
      return value.snapshot;
    }
    return validSnapshot(value) ? value : null;
  } catch {
    return null;
  }
}
export async function writeSnapshot(path, value) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(
      tmp,
      validSnapshot(value) ? chunks(value) : JSON.stringify(value),
      { mode: 0o600 },
    );
    await rename(tmp, path);
    return null;
  } catch {
    await unlink(tmp).catch(() => {});
    return "Catalog cache persistence is unavailable; fresh data remains available.";
  }
}
