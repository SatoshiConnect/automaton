import type {EconomyAsset, MarketStatus} from "./ledger.js";

export interface MarketQuote {
  base: EconomyAsset;
  quote: EconomyAsset;
  price: string;
  source: string;
  observedAt: string;
  liquidity: {status: "verified" | "unavailable"; notional?: string};
}

/**
 * Read-only exchange boundary. Implementations may query real markets but
 * must not contain private keys or an order-submission method.
 */
export interface ExchangeReadOnlyAdapter {
  readonly name: string;
  getQuote(base: EconomyAsset, quote: EconomyAsset): Promise<MarketQuote | null>;
  getLiquidity(asset: EconomyAsset): Promise<MarketQuote["liquidity"]>;
}

export interface MarketStatusRecord {
  asset: EconomyAsset;
  status: MarketStatus;
  source?: string;
  observedAt?: string;
  liquidity?: MarketQuote["liquidity"];
}

export function isVerifiableQuote(quote: MarketQuote): boolean {
  if (!quote.source.startsWith("https://")) return false;
  if (!/^\d+(\.\d+)?$/.test(quote.price)) return false;
  if (!Number.isFinite(Date.parse(quote.observedAt))) return false;
  return quote.liquidity.status === "verified";
}
