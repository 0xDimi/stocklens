# Stocklens

**One stock. Compare its tokens.**

The same stock can have several tokenized versions, each with a different ticker, issuer and network. Stocklens brings them together so you can compare your options before choosing where to buy.

**[Try Stocklens →](https://stocklens-osft.onrender.com)** · [Explore Markets](https://stocklens-osft.onrender.com/?page=markets)

![Stocklens comparison showing listed price, equivalent-share price and premium](docs/evidence/stocklens-comparison.png)

## How it works

1. **Search a stock**, such as NVIDIA, Apple or Tesla.
2. **Compare its tokenized versions** by issuer, network, price, liquidity and product terms.
3. **Enter an amount** to compare supported buy quotes and see how much equivalent stock exposure each offers.
4. **Open the venue** to review its latest quote and access requirements.

No account or wallet connection is needed to explore Stocklens. Purchases happen on the venue you choose.

## Explore the market

The **Markets** page puts tokenized stocks and ETFs in one searchable view. Browse prices, trading volume, networks and available versions, alongside onchain premiums, company market caps and P/E ratios where data is available.

Open a stock for its price history, issuers, networks and contracts. Select up to five stocks for a side-by-side market comparison, or compare token versions of the same stock. Save assets to your watchlist and filter by issuer or network.

## Opportunities

[Opportunities](https://stocklens-osft.onrender.com/?page=opportunities) ranks share-equivalent pool prices across eligible stocks and ETFs in the catalog. Compare a pool with a synchronized Nasdaq price, the last close, another issuer or another network. The page lists its coverage and missing references. The default liquidity floor is $10,000 per pool.

Check a row for an indicative buy at 100, 1,000, 5,000 or 10,000 USDC. In the live reference view you can check up to three rows in the selected order. The buy ranking excludes expired quotes, unverified conversions, reported price impact above 5% and absolute gaps above 5%. An observed price gap does not establish a profitable trade. Gas, approvals, bridging, access restrictions and resale proceeds are outside the calculation.

The server primes one batch and shares an in-memory feed across visitors. The first batches prioritize previously liquid ISINs with no saved prices. A rolling sweep checks up to 90 more candidates every 45 seconds while active, with a 30-minute revisit target. Stocks must have valid ISINs and unambiguous supported contracts. Eligible contracts target 60, 85 or 125 seconds between checks by liquidity. Actual intervals depend on provider response times. Discovery pauses after two minutes without readers and restarts on demand.

Pool and live reference observations expire within five minutes and must be within two minutes of one another. Only closed-session references can use an older trade date. Gaps above 5% in either direction are counted separately and excluded. A new process starts with empty rankings, and missing providers can reduce coverage. Buy checks are limited to two concurrent routes and 30 starts per minute. Run `npm run integration:opportunities` against the local server to check coverage and all four order sizes with real providers.

## Tokenized gold

[Gold](https://stocklens-osft.onrender.com/?page=gold) compares PAXG, XAUT (including bridged XAUT0), DGLD and VNXAU. The reviewed contracts and issuer disclosures live in `server/gold-registry.mjs`. Each row represents one network and contract. The highest-liquidity qualifying pool supplies the displayed price and 24-hour activity. One troy ounce equals 31.1034768 grams. VNXAU uses grams. Cross-chain supply and market capitalization are omitted to avoid double counting.

[Gold opportunities](https://stocklens-osft.onrender.com/?page=opportunities&asset=gold) ranks price differences against spot, across issuers or across networks. Spot premiums require an open Pyth session and a recent Gold API observation. A recent Chainlink discrepancy over 1% pauses spot comparisons. Pool observation times indicate retrieval, and trades can be older. The price gaps do not establish that a resale is possible.

Gold loads on demand. A shared in-memory snapshot refreshes at most once per minute while requested. Users can request indicative USDC buys in four sizes. Orders assume USDC parity, exclude gas from the ranking and expire within 30 seconds. Gold caps quote starts at 30 per minute and two at a time across users. The feature adds no CoinGecko calls, paid feeds or persistent storage. Run `npm run integration:gold` with `STOCKLENS_URL` pointing to the server for contract and live order checks.

## Explore issuers

The **[Issuers](https://stocklens-osft.onrender.com/?page=issuers)** page compares reported token market caps, market share, trading volume and asset coverage. Open an issuer for its mapped securities, networks and product terms, then continue straight into Compare.

Source dates and reporting coverage stay visible. Market share uses the reported caps available for the tracked issuers; it is not a claim of complete global coverage.

## Methodology

- **Coverage.** The catalog counts mapped assets. The priced count covers distinct assets with a positive tokenized price in the market pages loaded so far. Pre-IPO entries have a separate filter.
- **Prices.** CoinGecko market observations are separate from size-specific buy quotes. Nasdaq supplies listed references where the identity matches. When the reference is the last close, the comparison shows the gap between the onchain price and the listed close.
- **Buy depth.** Test 100, 1,000, 10,000 and 100,000 USDC on one contract and network. Report the largest tested order whose quoted cost per equivalent share is at most 1% above the 100 USDC quote. Quotes exclude gas and expire. A small-order quote can itself be expensive.
- **Terms and market share.** Terms link to issuer disclosures. Jurisdiction and redemption rules can depend on the venue and investor. Issuer shares use available reported token caps for the tracked universe.
- **Usage and history.** First-party aggregate counts cover selected catalog assets and quote venue clicks, without retaining search text, wallet addresses, cookies or visitor IDs in the analytics. The app honors Global Privacy Control and Do Not Track. The archive records observations as they arrive, with original timestamps.

The source code is available under the [MIT License](LICENSE). Third-party data, logos and trademarks remain subject to their respective terms.

## Work in progress

Stocklens is a public portfolio project under active development. Coverage varies by asset and provider. Missing data and older observations are labeled in the app.

Buy comparisons use verified share conversions where available. Quotes expire, and gas, bridging and other separate costs are excluded from the comparison.

---

Building from source? See the [development guide](DEVELOPMENT.md) and [deployment instructions](DEPLOY.md).
