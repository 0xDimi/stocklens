// Reviewed 2026-12-23. Contract decimals are independently checked on buy routes.
// No ticker matching or inheritance from the equity catalog.
const paxos = "https://docs.paxos.com/guides/path/supported-networks";
const tether = "https://tether.to/en/supported-protocols/";
const tenet = "https://docs.tenet.network/technical-documentation/deployments";
const dgld = "https://dgld.ch/";
const vnx = "https://vnx.li/vnxau-transparency";
export const products = [
  {
    id: "PAXG",
    name: "PAX Gold",
    issuer: "Paxos",
    backing:
      "Fractional ownership of segregated London Good Delivery gold. Paxos holds the bars for token holders.",
    redemption:
      "Direct physical redemption requires at least 430 PAXG per London Good Delivery bar, plus a fee. Paxos account and eligibility checks apply.",
    controls:
      "Paxos reserves the right to freeze access to tokens or backing gold.",
    terms:
      "https://www.paxos.com/terms-and-conditions/pax-gold-terms-conditions",
    reports: "https://www.paxos.com/transparency/paxg",
  },
  {
    id: "XAUT",
    name: "Tether Gold",
    issuer: "TG Commodities",
    backing:
      "Ownership of gold on allocated Good Delivery bars in Switzerland. XAUT0 represents XAUT locked on Ethereum through TENET.",
    redemption:
      "Verified customers redeem whole bars in 430-token increments, adjusted to actual weight. Tether lists a 0.25% redemption fee plus applicable costs.",
    controls:
      "XAUT0 adds bridge and messaging risk. Confirm supported redemption networks and eligibility with Tether before transferring.",
    terms: "https://gold.tether.to/legal/feeschedule",
    reports: "https://gold.tether.to/reports",
    extra: [
      ["Tether FAQ", "https://gold.tether.to/faq"],
      ["TENET", "https://docs.tenet.network/"],
    ],
  },
  {
    id: "DGLD",
    name: "DGLD",
    issuer: "Gold Token SA",
    backing:
      "Co-ownership of allocated gold under Swiss law. MKS PAMP SA holds the gold in segregated Swiss vaults.",
    redemption:
      "DGLD lists delivery from 1 gram through approved retail partners, subject to compliance checks. Creation, burning and delivery can incur fees.",
    controls:
      "The terms allow blockchain address freezes. Physical delivery and resale are separate processes.",
    terms: "https://dgld.ch/docs/terms",
    reports: "https://dgld.ch/audits",
    extra: [["Delivery FAQ", "https://dgld.ch/about-faq"]],
  },
  {
    id: "VNXAU",
    name: "VNX Gold",
    issuer: "VNX Commodities AG",
    backing:
      "Allocated physical gold in Liechtenstein and Switzerland. Each token represents one gram.",
    redemption:
      "VNX says it does not offer public VNXAU purchase, sale or trading services. Check the applicable agreement for physical delivery rights, minimums and fees.",
    controls:
      "Existing rights depend on contractual arrangements. Direct eligibility and contract freeze controls have not been verified here.",
    terms: "https://vnx.li/vnxau",
    reports: vnx,
  },
];
export const routes = [
  ["PAXG", "Ethereum", "0x45804880de22913dafe09f4980848ece6ecbaf78", 18, paxos],
  ["PAXG", "Base", "0xe904aea5e1b110c9174728fa2effc8aed19e98ef", 18, paxos],
  ["PAXG", "Solana", "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", 6, paxos],
  ["XAUT", "Ethereum", "0x68749665ff8d2d112fa859aa293f07a622782f38", 6, tether],
  [
    "XAUT0",
    "BinanceSmartChain",
    "0x21cAef8A43163Eea865baeE23b9C2E327696A3bf",
    6,
    tenet,
  ],
  ["XAUT0", "Solana", "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P", 6, tenet],
  ["XAUT0", "HyperEVM", "0xf4d9235269a96aadafc9adae454a0618ebe37949", 6, tenet],
  ["DGLD", "Ethereum", "0xA9299C296d7830A99414d1E5546F5171fA01E9c8", 18, dgld],
  ["DGLD", "Base", "0xe908475f8Beb7A138B0dc6eb5A05cb27068ffB9A", 18, dgld],
  ["VNXAU", "Base", "0xac3fe22294beaed9d1fd752323a6d06d12ff3098", 18, vnx],
  ["VNXAU", "Solana", "9TPL8droGJ7jThsq4momaoz6uhTcvX2SeMqipoPmNa8R", 9, vnx],
].map(([symbol, chain, address, decimals, source]) => ({
  key: symbol + "-" + chain,
  symbol,
  chain,
  address,
  decimals,
  source,
  product: symbol === "XAUT0" ? "XAUT" : symbol,
  unit: symbol === "VNXAU" ? "g" : "oz",
}));
