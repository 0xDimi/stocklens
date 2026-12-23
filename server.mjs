import { createServer } from "node:http";
import { join } from "node:path";
import { createMarketArchive } from "./server/market-archive.mjs";
import { createUsageCounts } from "./server/usage-counts.mjs";
import { gzip } from "node:zlib";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  productsView,
  marketsView,
  historyView,
  validateView,
} from "./server/workspace.mjs";
import { screenerView, venuesView } from "./server/market-desk.mjs";
import { fundamentalsView } from "./server/fundamentals.mjs";
import { streamMarketDetails } from "./server/market-stream.mjs";
import { resolveMarketDetailStocks } from "./server/market-details.mjs";
import { marketDetailsView } from "./server/market-details.mjs";
import { issuersView, issuerAssetsView } from "./server/issuers.mjs";
import { loadCatalog } from "./server/catalog.mjs";
import { pagePath } from "./src/page-routes.mjs";
import {
  addPageMetadata,
  publicPage,
  siteOrigin,
  sitemap,
} from "./server/public-pages.mjs";
import { gold } from "./server/gold.mjs";
import { opportunities } from "./server/opportunities.mjs";
import { buyDepth } from "./server/buy-depth.mjs";
import { compareStock, validateComparison } from "./server/quotes.mjs";
import { readRuntime, clientIdentity } from "./server/runtime.mjs";
const { version: appVersion } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/favicon.ico", ["assets/favicon.ico", "image/x-icon"]],
  ...[
    "app.mjs",
    "gold.mjs",
    "gold-model.mjs",
    "gold.css",
    "opportunities.mjs",
    "opportunities.css",
    "opportunity-model.mjs",
    "page-routes.mjs",
    "theme.mjs",
    "theme.css",
    "discover.mjs",
    "discover.css",
    "comparison-ui.mjs",
    "comparison-state.mjs",
    "quote-support.mjs",
    "product-terms.mjs",
    "product-terms.css",
    "home-comparison.css",
    "reference-view.mjs",
    "stock-pages.mjs",
    "asset-comparison-model.mjs",
    "comparison-ui.css",
    "stock-pages.css",
    "data.mjs",
    "model.mjs",
    "views.mjs",
    "chart.mjs",
    "terminal.mjs",
    "styles.css",
    "brands.mjs",
    "market-model.mjs",
    "market-stream.mjs",
    "markets-page.mjs",
    "market-feed.mjs",
    "market-observations.mjs",
    "issuer-model.mjs",
    "issuers-page.mjs",
    "issuers-page.css",
  ].map((name) => [
    "/src/" + name,
    [
      "src/" + name,
      name.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "text/javascript; charset=utf-8",
    ],
  ]),
]);
for (const name of readdirSync(new URL("./assets/logos/", import.meta.url)))
  if (/^[a-zA-Z0-9_.-]+\.png$/.test(name))
    files.set("/assets/logos/" + name, ["assets/logos/" + name, "image/png"]);
// A single graph revision prevents browser caches from mixing releases.
const revisionHash = createHash("sha256");
for (const [path, [file, type]] of files)
  if (/^(text\/|application\/javascript)/.test(type))
    revisionHash
      .update(path)
      .update(readFileSync(new URL(file, import.meta.url)));
const assetRevision = revisionHash.digest("hex").slice(0, 12);
// Fetch the same static import graph in parallel on a direct Opportunities visit.
// versionAsset applies the same revision to preload URLs and module imports.
const opportunityPreloads = [
  '<link rel="preload" href="/api/opportunities" as="fetch" crossorigin="anonymous" />',
  ...[...files.keys()]
    .filter(
      (name) =>
        name.endsWith(".mjs") &&
        !name.startsWith("/src/gold") &&
        !["/src/theme.mjs", "/src/app.mjs"].includes(name),
    )
    .map((name) => `<link rel="modulepreload" href="${name}" />`),
].join("\n    ");
const goldPreloads = [
  '<link rel="preload" href="/api/gold" as="fetch" crossorigin="anonymous" />',
  '<link rel="stylesheet" href="/src/gold.css" id="gold-style" />',
  '<link rel="modulepreload" href="/src/gold.mjs" />',
  '<link rel="modulepreload" href="/src/gold-model.mjs" />',
].join("\n    ");
function pageHints(url) {
  if (url.pathname !== "/") return "";
  const page = url.searchParams.get("page"),
    asset = url.searchParams.get("asset");
  if (page === "gold") return goldPreloads;
  if (page !== "opportunities") return "";
  if (asset === "gold") return goldPreloads;
  return opportunityPreloads + (asset === "all" ? goldPreloads : "");
}
function versionAsset(body, type) {
  if (type.startsWith("text/html"))
    return body
      .toString()
      .replace(
        /(src|href)="(\/src\/[^"?]+\.(?:mjs|css))"/g,
        (_, attribute, path) => `${attribute}="${path}?v=${assetRevision}"`,
      );
  if (type.startsWith("text/javascript"))
    return body
      .toString()
      .replace(
        /(from\s+["'])(\.\/[^"'?]+\.mjs)(["'])/g,
        (_, prefix, path, quote) =>
          `${prefix}${path}?v=${assetRevision}${quote}`,
      );
  return body;
}
const securityHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://coin-images.coingecko.com https://assets.coingecko.com https://xstocks-metadata.backed.fi https://cdn.ondo.finance; connect-src 'self' https://api.coingecko.com; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
function deadline(work, ms) {
  let timer;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error("Data request timed out. Please retry shortly.")),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
// Native enrichment replaces a stock's products array. Invalidate the wire
// representation on either a new catalog or a changed set of products.
class CatalogPayload {
  constructor(index, stocks) {
    this.body = JSON.stringify(index);
    this.products = stocks.map((s) => s.products);
  }
  compress() {
    this.gzip ??= new Promise((resolve) =>
      gzip(this.body, { level: 7 }, (error, compressed) =>
        resolve(error ? null : compressed),
      ),
    );
    return this.gzip;
  }
}
const indexes = new WeakMap();
function catalogIndex(catalog) {
  const cached = indexes.get(catalog);
  if (
    cached &&
    cached.products.length === catalog.stocks.length &&
    catalog.stocks.every((s, i) => s.products === cached.products[i])
  )
    return cached;
  const { pendingProducts, ...index } = catalog;
  index.stocks = catalog.stocks.map(
    ({ id, rwaId, ticker, name, category, sourceAt, products }) => ({
      id,
      rwaId,
      ticker,
      name,
      category,
      sourceAt,
      products: products.map(
        ({ issuer, issuerName, symbol, wrapped, coinId, deployments }) => ({
          issuer,
          issuerName,
          symbol,
          wrapped,
          coinId,
          deployments: deployments.map(({ chain }) => ({
            chain,
          })),
        }),
      ),
    }),
  );

  const value = new CatalogPayload(index, catalog.stocks);
  indexes.set(catalog, value);
  return value;
}
export function createApp({
  getCatalog = loadCatalog,
  compare = compareStock,
  products = productsView,
  markets = marketsView,
  history = historyView,
  screener = screenerView,
  venues = venuesView,
  issuers = issuersView,
  issuerAssets = issuerAssetsView,
  runtime = {},
} = {}) {
  const config = { ...readRuntime(), ...runtime };
  const traffic = new Map();
  const origin = siteOrigin(process.env.STOCKLENS_PUBLIC_URL);
  const { record: archive, flush: flushArchive } = createMarketArchive(
    process.env.STOCKLENS_ARCHIVE_DIR ||
      join(config.cacheDir, "market-archive"),
  );
  const archiveDetail = (row) => {
    for (const [series, metric] of [
      ["spot", row.spotPremium],
      ["indicative-buy", row.premium],
    ]) {
      if (!metric || metric.stale || !Number.isFinite(metric.value)) continue;
      archive(series, row.id, metric.priceAt, {
        token: metric.symbol,
        chain: metric.chain,
        price: metric.price,
        listedPrice: metric.referencePrice,
        referenceAt: metric.referenceAt,
        referenceBasis: metric.referenceBasis,
        gapPct: metric.value,
        source: metric.source,
      });
    }
  };
  let recordUsage;
  let observedCatalog = null;
  let readyWork,
    readyUntil = 0,
    readyValue;
  const readiness = () => {
    if (readyUntil > Date.now()) return Promise.resolve(readyValue);
    if (readyWork) return readyWork;
    readyWork = deadline(getCatalog, 30000)
      .then((catalog) => {
        readyValue =
          Array.isArray(catalog?.stocks) && catalog.stocks.length > 0;
        readyUntil = Date.now() + 10000;
        return readyValue;
      })
      .catch(() => {
        readyValue = false;
        readyUntil = Date.now() + 3000;
        return false;
      })
      .finally(() => {
        readyWork = null;
      });
    return readyWork;
  };
  const server = createServer(
    {
      requestTimeout: 30000,
      headersTimeout: 10000,
      keepAliveTimeout: 5000,
      maxHeaderSize: 16384,
    },
    async (request, response) => {
      const send = (
        status,
        data,
        type = "application/json; charset=utf-8",
        extra = {},
      ) => {
        const wire = data instanceof CatalogPayload ? data : null;
        const body = wire
          ? wire.body
          : typeof data === "string" || Buffer.isBuffer(data)
            ? data
            : JSON.stringify(data);
        const headers = {
          ...securityHeaders,
          ...(config.production
            ? { "Strict-Transport-Security": "max-age=31536000" }
            : {}),
          "Content-Type": type,
          Vary: "Accept-Encoding",
          ...extra,
        };
        const finish = (payload, compressed = false) => {
          if (response.destroyed || response.writableEnded) return;
          response.writeHead(status, {
            ...headers,
            ...(compressed ? { "Content-Encoding": "gzip" } : {}),
          });
          response.end(request.method === "HEAD" ? undefined : payload);
        };
        const encodings = String(request.headers["accept-encoding"] || "")
          .split(",")
          .map((item) => {
            const [name, ...params] = item.trim().toLowerCase().split(";");
            const quality = params.find((p) => p.trim().startsWith("q="));
            return [name, quality ? Number(quality.trim().slice(2)) : 1];
          });
        const quality =
          encodings.find(([name]) => name === "gzip")?.[1] ??
          encodings.find(([name]) => name === "*")?.[1] ??
          0;
        if (
          quality > 0 &&
          quality <= 1 &&
          Buffer.byteLength(body) >= 65536 &&
          /^(application\/json|text\/)/.test(type)
        ) {
          if (wire) {
            wire
              .compress()
              .then((bytes) => finish(bytes || body, Boolean(bytes)));
            return;
          }
          gzip(body, { level: 3 }, (error, compressed) =>
            finish(error ? body : compressed, !error),
          );
        } else finish(body);
      };
      try {
        const usage =
          request.method === "POST" &&
          /^\/api\/usage(?:\?|$)/.test(request.url || "");
        if (!usage && !["GET", "HEAD"].includes(request.method)) {
          send(405, { error: "Use GET to read this endpoint." }, undefined, {
            Allow: "GET, HEAD",
          });
          return;
        }
        if (!request.url || request.url.length > 2048) {
          send(414, { error: "Request URL is too long." });
          return;
        }
        const url = new URL(request.url, "http://localhost");
        if (url.pathname === "/api/health") {
          send(200, { status: "ok", version: appVersion });
          return;
        }
        if (url.pathname === "/api/ready") {
          const ready = await readiness();
          send(ready ? 200 : 503, {
            status: ready ? "ready" : "unavailable",
            catalogReady: ready,
          });
          return;
        }
        if (url.pathname.startsWith("/api/")) {
          const now = Date.now(),
            ip = clientIdentity(request, config.trustedProxies);
          let limit = traffic.get(ip);
          if (!limit || limit.until <= now) {
            if (traffic.size >= 10000) {
              for (const [key, value] of traffic)
                if (value.until <= now) traffic.delete(key);
            }
            if (!limit && traffic.size >= 10000) {
              send(503, { error: "Service is busy. Please retry shortly." });
              return;
            }
            limit = { count: 0, until: now + 60000 };
            traffic.set(ip, limit);
          }
          if (++limit.count > config.rateLimit) {
            send(
              429,
              { error: "Too many requests. Please wait a minute." },
              undefined,
              {
                "Retry-After": String(
                  Math.max(1, Math.ceil((limit.until - now) / 1000)),
                ),
              },
            );
            return;
          }
          try {
            if (url.pathname === "/api/usage") {
              const event = url.searchParams.get("event");
              const value = url.searchParams.get("value");
              if (
                !usage ||
                request.headers["sec-fetch-site"] !== "same-origin" ||
                request.headers["sec-gpc"] === "1" ||
                request.headers.dnt === "1"
              ) {
                send(204, "");
                return;
              }
              if (event === "stock-selected" && observedCatalog?.has(value))
                recordUsage(event, value);
              if (event === "venue-opened") recordUsage(event, "quote");
              send(204, "");
              return;
            }
            if (url.pathname === "/api/gold") {
              send(200, await deadline(() => gold(url.searchParams), 12500));
              return;
            }
            if (url.pathname === "/api/opportunities") {
              send(
                200,
                await deadline(() => opportunities(url.searchParams), 18000),
              );
              return;
            }
            if (url.pathname === "/api/catalog") {
              const catalog = await deadline(getCatalog, 35000);
              observedCatalog = new Set(catalog.stocks.map((s) => s.id));
              if (url.searchParams.get("view") === "index") {
                send(200, catalogIndex(catalog));
              } else if (url.searchParams.get("view") === "pending")
                send(200, { pendingProducts: catalog.pendingProducts || [] });
              else if (url.searchParams.get("view") === "asset") {
                const stock = catalog.stocks.find(
                  (s) => s.id === url.searchParams.get("id"),
                );
                if (stock) send(200, { stock });
                else send(404, { error: "Asset unavailable." });
              } else send(200, catalog);
              return;
            }
            if (url.pathname === "/api/market-stream") {
              await deadline(
                () => resolveMarketDetailStocks(url.searchParams),
                35000,
              );
              response.writeHead(200, {
                ...securityHeaders,
                "Content-Type": "application/x-ndjson; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
              });
              response.flushHeaders();
              const write = (event) => {
                if (!response.destroyed && !response.writableEnded)
                  response.write(JSON.stringify(event) + "\n");
              };
              try {
                await deadline(
                  () =>
                    streamMarketDetails(url.searchParams, (row) => {
                      archiveDetail(row);
                      write({ type: "row", row });
                    }),
                  35000,
                );
                write({ type: "done" });
              } catch (error) {
                write({
                  type: "error",
                  error: error.message || "Market data refresh failed",
                });
              }
              response.end();
              return;
            }
            if (url.pathname === "/api/market-details") {
              const data = await deadline(
                () => marketDetailsView(url.searchParams),
                35000,
              );
              data.rows.forEach(archiveDetail);
              send(200, data);
              return;
            }
            if (url.pathname === "/api/fundamentals") {
              send(
                200,
                await deadline(() => fundamentalsView(url.searchParams), 35000),
              );
              return;
            }
            if (url.pathname === "/api/screener") {
              send(
                200,
                await deadline(() => screener(url.searchParams), 35000),
              );
              return;
            }
            if (
              url.pathname === "/api/issuers" ||
              url.pathname === "/api/issuer-assets"
            ) {
              const issuerView =
                url.pathname === "/api/issuers" ? issuers : issuerAssets;
              const data = await deadline(
                () => issuerView(url.searchParams),
                35000,
              );
              for (const issuer of data.issuers || []) {
                if (Number.isFinite(issuer.market?.marketCap))
                  archive("issuer-cap", issuer.id, issuer.market.sourceAt, {
                    marketCap: issuer.market.marketCap,
                  });
              }
              send(200, data);
              return;
            }
            const views = {
              "/api/products": products,
              "/api/markets": markets,
              "/api/history": history,
              "/api/venues": venues,
            };
            if (views[url.pathname]) {
              let query;
              try {
                query = validateView(url.searchParams);
              } catch (error) {
                send(400, { error: error.message });
                return;
              }
              send(
                200,
                await deadline(
                  () => views[url.pathname](query, url.searchParams),
                  35000,
                ),
              );
              return;
            }
            if (url.pathname === "/api/buy-depth") {
              const depth = await deadline(
                () => buyDepth(url.searchParams),
                35000,
              );
              if (depth.largestTested !== null)
                archive("buy-depth", depth.id, depth.observedAt, {
                  largestTested: depth.largestTested,
                  rows: depth.rows,
                });
              send(200, depth);
              return;
            }
            if (url.pathname === "/api/compare") {
              let query;
              try {
                query = validateComparison(url.searchParams);
              } catch (error) {
                send(400, { error: error.message });
                return;
              }
              if (
                request.headers.accept !== "application/x-ndjson" ||
                request.method !== "GET"
              ) {
                send(200, await deadline(() => compare(query), 35000));
                return;
              }
              response.writeHead(200, {
                ...securityHeaders,
                "Content-Type": "application/x-ndjson; charset=utf-8",
                "Cache-Control": "no-store, no-transform",
                "X-Accel-Buffering": "no",
              });
              response.flushHeaders();
              const write = (event) => {
                if (!response.destroyed && !response.writableEnded)
                  response.write(JSON.stringify(event) + "\n");
              };
              try {
                const data = await deadline(
                  () =>
                    compare(query, (row) => {
                      if (row.status === "quoted" && row.expiresAt > Date.now())
                        write({
                          type: "quote",
                          row: { ...row, rankable: false },
                        });
                    }),
                  35000,
                );
                write({ type: "done", data });
              } catch (error) {
                write({ type: "error", error: error.message });
              }
              response.end();
              return;
            }
            send(404, { error: "API endpoint not found." });
            return;
          } catch (error) {
            send(
              Number.isInteger(error.status) &&
                error.status >= 400 &&
                error.status < 600
                ? error.status
                : 503,
              { error: error.message },
            );
            return;
          }
        }
        if (url.pathname === "/robots.txt") {
          send(
            200,
            "User-agent: *\nDisallow: /api/\nSitemap: " +
              origin +
              "/sitemap.xml\n",
            "text/plain; charset=utf-8",
          );
          return;
        }
        const cleanRoute = pagePath(url.pathname);
        const needsCatalog =
          cleanRoute ||
          ["stock", "ticker", "issuer"].some((key) =>
            url.searchParams.has(key),
          );
        if (
          url.pathname === "/sitemap.xml" ||
          cleanRoute ||
          url.pathname === "/"
        ) {
          let stocks = [];
          if (needsCatalog || url.pathname === "/sitemap.xml") {
            try {
              stocks = (await deadline(getCatalog, 15000)).stocks;
            } catch {
              if (url.pathname === "/sitemap.xml") {
                send(
                  503,
                  "Catalog temporarily unavailable",
                  "text/plain; charset=utf-8",
                );
                return;
              }
              if (cleanRoute) {
                const shell = await readFile(
                  new URL("./index.html", import.meta.url),
                );
                send(
                  503,
                  versionAsset(shell, "text/html"),
                  "text/html; charset=utf-8",
                  { "Retry-After": "15" },
                );
                return;
              }
            }
          }
          if (url.pathname === "/sitemap.xml") {
            send(
              200,
              sitemap(stocks, origin),
              "application/xml; charset=utf-8",
            );
            return;
          }
          const page = publicPage(url, stocks, origin);
          if (!page) {
            send(404, "Page not found", "text/plain; charset=utf-8");
            return;
          }
          const html = await readFile(
            new URL("./index.html", import.meta.url),
            "utf8",
          );
          send(
            200,
            versionAsset(
              addPageMetadata(
                html.replace("</head>", pageHints(url) + "\n  </head>"),
                page,
              ),
              "text/html",
            ),
            "text/html; charset=utf-8",
          );
          return;
        }
        const file = files.get(url.pathname);
        if (!file) {
          send(404, "Not found", "text/plain; charset=utf-8");
          return;
        }
        const body = await readFile(new URL(file[0], import.meta.url));
        send(200, versionAsset(body, file[1]), file[1], {
          "Cache-Control":
            config.production && url.pathname !== "/"
              ? "public, max-age=300, must-revalidate"
              : "no-store",
        });
      } catch (error) {
        console.error("Request failed:", error.code || "internal error");
        if (!response.headersSent)
          send(500, { error: "The request could not be completed." });
        else response.end();
      }
    },
  );
  recordUsage = createUsageCounts(server);
  server.flushArchive = flushArchive;
  return server;
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) ===
    fileURLToPath(pathToFileURL(process.argv[1]))
) {
  const config = readRuntime();
  const server = createApp({ runtime: config });
  // Start loading the checksummed snapshot before traffic arrives.
  if (config.production)
    loadCatalog()
      .then((c) => catalogIndex(c).compress())
      .catch(() => {});
  // Prime one batch after startup. Only visits keep discovery running.
  if (config.production)
    setTimeout(() => opportunities.refresh(), 3000).unref();
  server.on("error", (error) => {
    console.error(`Cannot start Stocklens: ${error.code || "listen error"}`);
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () =>
    console.log(`Stocklens listening on ${config.host}:${config.port}`),
  );
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      const timer = setTimeout(() => {
        server.closeAllConnections();
        process.exit(1);
      }, config.shutdownMs);
      timer.unref();
      server.close(() => {
        server.flushArchive().finally(() => {
          clearTimeout(timer);
          process.exit(0);
        });
      });
      server.closeIdleConnections();
    });
}
