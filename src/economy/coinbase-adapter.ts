import type { EconomyAsset } from "./ledger.js";
import type { ExchangeReadOnlyAdapter, MarketQuote } from "./exchange-adapter.js";

const SUPPORTED_HOST = "api.coinbase.com";
const PRODUCT_ASSETS: Partial<Record<EconomyAsset, string>> = {
  BTC: "BTC",
  ETH: "ETH",
};

type FetchLike = typeof fetch;

interface ProductResponse {
  price?: unknown;
  volume_24h?: unknown;
  product_id?: unknown;
  quote_currency_id?: unknown;
  base_currency_id?: unknown;
  is_disabled?: unknown;
  trading_disabled?: unknown;
}

interface TickerResponse {
  trades?: Array<{ time?: unknown }>;
}

export interface CoinbaseReadOnlyAdapterOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  maxAgeMs?: number;
}

/** Read-only Coinbase Advanced Trade public market-data adapter. */
export class CoinbaseReadOnlyAdapter implements ExchangeReadOnlyAdapter {
  readonly name = "coinbase-public-read-only";
  private readonly baseUrl: URL;
  private readonly fetchImpl: FetchLike;
  private readonly maxAgeMs: number;

  constructor(options: CoinbaseReadOnlyAdapterOptions = {}) {
    const baseUrl = new URL(options.baseUrl ?? "https://api.coinbase.com/api/v3/brokerage/market");
    if (baseUrl.protocol !== "https:" || baseUrl.hostname !== SUPPORTED_HOST) {
      throw new Error("Coinbase adapter permits only the official HTTPS public market API");
    }

    this.baseUrl = baseUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
  }

  async getQuote(base: EconomyAsset, quote: EconomyAsset): Promise<MarketQuote | null> {
    const baseSymbol = PRODUCT_ASSETS[base];
    if (!baseSymbol || quote !== "USDC") return null;

    const productId = `${baseSymbol}-USDC`;
    const productUrl = this.endpoint(`products/${productId}`);
    const tickerUrl = this.endpoint(`products/${productId}/ticker`);
    const [productResponse, tickerResponse] = await Promise.all([
      this.get(productUrl),
      this.get(tickerUrl),
    ]);
    if (!productResponse.ok || !tickerResponse.ok) return null;

    const product = await productResponse.json().catch(() => null) as ProductResponse | null;
    const ticker = await tickerResponse.json().catch(() => null) as TickerResponse | null;
    if (!product || !ticker) return null;
    if (product.product_id !== productId || product.quote_currency_id !== "USDC" || product.base_currency_id !== baseSymbol) return null;
    if (product.is_disabled === true || product.trading_disabled === true) return null;

    const price = asDecimal(product.price);
    const volume = asDecimal(product.volume_24h);
    const observedAt = asRecentTradeTimestamp(ticker.trades?.[0]?.time, this.maxAgeMs);
    if (!price || !observedAt) return null;

    return {
      base,
      quote,
      price,
      source: productUrl.toString(),
      observedAt: observedAt.toISOString(),
      liquidity: volume
        ? { status: "verified", notional: volume }
        : { status: "unavailable" },
    };
  }

  async getLiquidity(asset: EconomyAsset): Promise<MarketQuote["liquidity"]> {
    const quote = await this.getQuote(asset, "USDC");
    return quote?.liquidity ?? { status: "unavailable" };
  }

  private endpoint(path: string): URL {
    return new URL(path, `${this.baseUrl.toString().replace(/\/$/, "")}/`);
  }

  private get(url: URL): Promise<Response> {
    return this.fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  }
}

function asDecimal(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  return Number(value) > 0 ? value : null;
}

function asRecentTradeTimestamp(value: unknown, maxAgeMs: number): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) return null;
  const now = Date.now();
  if (now - timestamp > maxAgeMs || timestamp > now + 5 * 60_000) return null;
  return date;
}
