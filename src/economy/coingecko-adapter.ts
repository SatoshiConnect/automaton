import type { EconomyAsset } from "./ledger.js";
import type { ExchangeReadOnlyAdapter, MarketQuote } from "./exchange-adapter.js";

const SUPPORTED_HOSTS = new Set(["api.coingecko.com", "pro-api.coingecko.com"]);
const ASSET_IDS: Partial<Record<EconomyAsset, string>> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  USDC: "usd-coin",
};

type FetchLike = typeof fetch;

interface CoinGeckoPricePoint {
  usdc?: unknown;
  usdc_24h_vol?: unknown;
  last_updated_at?: unknown;
}

export interface CoinGeckoReadOnlyAdapterOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  maxAgeMs?: number;
  apiKey?: string;
}

/** Read-only crypto-to-USDC market observations from CoinGecko. */
export class CoinGeckoReadOnlyAdapter implements ExchangeReadOnlyAdapter {
  readonly name = "coingecko-read-only";
  private readonly baseUrl: URL;
  private readonly fetchImpl: FetchLike;
  private readonly maxAgeMs: number;
  private readonly apiKey?: string;

  constructor(options: CoinGeckoReadOnlyAdapterOptions = {}) {
    const baseUrl = new URL(options.baseUrl ?? "https://api.coingecko.com/api/v3");
    if (baseUrl.protocol !== "https:" || !SUPPORTED_HOSTS.has(baseUrl.hostname)) {
      throw new Error("CoinGecko adapter permits only the official HTTPS API hosts");
    }

    this.baseUrl = baseUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
    this.apiKey = options.apiKey?.trim() || undefined;
  }

  async getQuote(base: EconomyAsset, quote: EconomyAsset): Promise<MarketQuote | null> {
    const baseId = ASSET_IDS[base];
    if (!baseId || quote !== "USDC") return null;

    const url = new URL("simple/price", `${this.baseUrl.toString().replace(/\/$/, "")}/`);
    url.searchParams.set("ids", baseId);
    url.searchParams.set("vs_currencies", "usdc");
    url.searchParams.set("include_24hr_vol", "true");
    url.searchParams.set("include_last_updated_at", "true");

    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(this.apiKey ? { "x-cg-pro-api-key": this.apiKey } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;

    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    const point = body?.[baseId] as CoinGeckoPricePoint | undefined;
    const price = asPositiveNumber(point?.usdc);
    const volume = asPositiveNumber(point?.usdc_24h_vol);
    const timestamp = asTimestamp(point?.last_updated_at);
    if (!price || !timestamp || Date.now() - timestamp.getTime() > this.maxAgeMs || timestamp.getTime() > Date.now() + 5 * 60_000) {
      return null;
    }

    return {
      base,
      quote,
      price: formatDecimal(price),
      source: url.toString(),
      observedAt: timestamp.toISOString(),
      liquidity: volume
        ? { status: "verified", notional: formatDecimal(volume) }
        : { status: "unavailable" },
    };
  }

  async getLiquidity(asset: EconomyAsset): Promise<MarketQuote["liquidity"]> {
    const quote = await this.getQuote(asset, "USDC");
    return quote?.liquidity ?? { status: "unavailable" };
  }
}

function asPositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function asTimestamp(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isFinite(date.getTime()) ? date : null;
}

function formatDecimal(value: number): string {
  return value.toFixed(18).replace(/0+$/, "").replace(/\.$/, "");
}
