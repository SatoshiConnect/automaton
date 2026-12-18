import { ulid } from "ulid";
import type { AutomatonDatabase } from "../types.js";
import { NsatGatewayReadOnly, type NsatAccountObservation } from "./nsat-gateway.js";
import { isVerifiableQuote, type ExchangeReadOnlyAdapter, type MarketQuote } from "./exchange-adapter.js";

export const ECONOMY_STATE_KEY = "nsat_economy_state";
export const ACCOUNTING_ASSET = "NSAT" as const;
export const SUPPORTED_ASSETS = ["NSAT", "BTC", "ETH", "USDC"] as const;
export type EconomyAsset = (typeof SUPPORTED_ASSETS)[number];
export type EconomyMode = "simulation" | "production";
export type MarketStatus = "Unpriced" | "Verified";
export type EconomyRequestType = "revenue" | "expense" | "exchange" | "transfer";

export interface EconomyEntry {
  id: string;
  occurredAt: string;
  type: EconomyRequestType;
  asset: EconomyAsset;
  amount: number;
  balanceAfter: number;
  reference?: string;
  metadata?: Record<string, unknown>;
}

export interface EconomyRequest {
  id: string;
  requestedAt: string;
  status: "pending" | "approved" | "rejected";
  type: EconomyRequestType;
  asset: EconomyAsset;
  amount: number;
  reference?: string;
  metadata?: Record<string, unknown>;
}

export interface EconomyState {
  version: 1;
  mode: EconomyMode;
  accountingAsset: typeof ACCOUNTING_ASSET;
  market: Record<EconomyAsset, { status: MarketStatus; source?: string; checkedAt?: string }>;
  balances: Partial<Record<EconomyAsset, number>>;
  entries: EconomyEntry[];
  requests: EconomyRequest[];
  liveObservation?: NsatAccountObservation;
}

const defaultState = (mode: EconomyMode): EconomyState => ({
  version: 1,
  mode,
  accountingAsset: ACCOUNTING_ASSET,
  market: {
    NSAT: {status: "Unpriced"},
    BTC: {status: "Unpriced"},
    ETH: {status: "Unpriced"},
    USDC: {status: "Unpriced"},
  },
  balances: {},
  entries: [],
  requests: [],
});

function validAsset(value: string): value is EconomyAsset {
  return (SUPPORTED_ASSETS as readonly string[]).includes(value);
}

/**
 * Local, append-only accounting boundary for the Automaton economy.
 * It never signs, broadcasts, buys, sells, or invents a market price.
 */
export class NsatEconomy {
  private readonly db: AutomatonDatabase;
  private readonly ownerIds: Set<string>;
  private readonly mode: EconomyMode;
  private readonly gateway?: NsatGatewayReadOnly;
  private readonly accountId?: string;
  private readonly marketAdapter?: ExchangeReadOnlyAdapter;
  private readonly marketRefreshIntervalMs: number;
  private lastMarketRefreshAt = 0;
  private state: EconomyState;

  constructor(db: AutomatonDatabase, options: {mode?: EconomyMode; ownerIds?: string[]; gatewayUrl?: string; accountId?: string; expectedNetworkId?: string; marketAdapter?: ExchangeReadOnlyAdapter; marketRefreshIntervalMs?: number} = {}) {
    this.db = db;
    this.mode = options.mode === "production" ? "production" : "simulation";
    this.ownerIds = new Set((options.ownerIds ?? []).filter(Boolean));
    this.accountId = options.accountId?.trim() || undefined;
    this.marketAdapter = options.marketAdapter;
    this.marketRefreshIntervalMs = options.marketRefreshIntervalMs ?? 5 * 60_000;
    this.gateway = options.gatewayUrl && this.accountId
      ? new NsatGatewayReadOnly(options.gatewayUrl, options.expectedNetworkId)
      : undefined;
    this.state = this.load();
  }

  private load(): EconomyState {
    try {
      const raw = this.db.getKV(ECONOMY_STATE_KEY);
      if (!raw) return defaultState(this.mode);
      const parsed = JSON.parse(raw) as Partial<EconomyState>;
      const fresh = defaultState(this.mode);
      return {
        ...fresh,
        ...parsed,
        mode: this.mode,
        accountingAsset: ACCOUNTING_ASSET,
        market: {...fresh.market, ...(parsed.market ?? {})},
        balances: {...(parsed.balances ?? {})},
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
      };
    } catch {
      return defaultState(this.mode);
    }
  }

  private persist(): void {
    this.db.setKV(ECONOMY_STATE_KEY, JSON.stringify(this.state));
  }

  snapshot(): EconomyState {
    return structuredClone(this.state);
  }

  async refreshLiveObservation(): Promise<NsatAccountObservation> {
    if (!this.gateway || !this.accountId) {
      return {accountId: this.accountId ?? "", status: "unavailable", balance128: null, sequence: null, observedAt: new Date().toISOString(), network: null};
    }
    const observation = await this.gateway.account(this.accountId);
    this.state.liveObservation = observation;
    this.persist();
    return observation;
  }

  /** Refresh verified crypto market observations without assigning NSAT a price. */
  async refreshMarketObservations(): Promise<MarketQuote[]> {
    if (!this.marketAdapter || Date.now() - this.lastMarketRefreshAt < this.marketRefreshIntervalMs) {
      return [];
    }

    this.lastMarketRefreshAt = Date.now();
    const quotes: MarketQuote[] = [];
    for (const asset of ["BTC", "ETH"] as const) {
      try {
        const quote = await this.marketAdapter.getQuote(asset, "USDC");
        if (quote && isVerifiableQuote(quote)) {
          this.recordVerifiedMarket(quote);
          quotes.push(quote);
        }
      } catch {
        // A market data outage must leave the last verified observation intact.
      }
    }
    return quotes;
  }

  balance(asset: EconomyAsset = ACCOUNTING_ASSET): number {
    return this.state.balances[asset] ?? 0;
  }

  /** Only an externally observed settlement may become a ledger entry. */
  requestRevenue(amount: number, reference: string, metadata?: Record<string, unknown>): EconomyRequest {
    return this.request({type: "revenue", asset: ACCOUNTING_ASSET, amount, reference, metadata});
  }

  request(input: {type: EconomyRequestType; asset: EconomyAsset; amount: number; reference?: string; metadata?: Record<string, unknown>}): EconomyRequest {
    if (!validAsset(input.asset) || !Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error("Invalid economy asset or positive amount required");
    }
    const request: EconomyRequest = {
      id: ulid(),
      requestedAt: new Date().toISOString(),
      status: "pending",
      ...input,
    };
    this.state.requests.push(request);
    this.persist();
    return request;
  }

  /** Owner approval records local accounting; wallet execution stays external. */
  approve(requestId: string, ownerId: string): {request: EconomyRequest; entry?: EconomyEntry} {
    if (!this.ownerIds.has(ownerId)) throw new Error("Owner approval required");
    const request = this.state.requests.find((item) => item.id === requestId);
    if (!request || request.status !== "pending") throw new Error("Pending economy request not found");
    const nextBalance = this.balance(request.asset) + (request.type === "expense" || request.type === "transfer" ? -request.amount : request.amount);
    if (nextBalance < 0) throw new Error("Insufficient NSAT/asset budget");
    const entry: EconomyEntry = {
      id: ulid(),
      occurredAt: new Date().toISOString(),
      type: request.type,
      asset: request.asset,
      amount: request.type === "expense" || request.type === "transfer" ? -request.amount : request.amount,
      balanceAfter: nextBalance,
      reference: request.reference,
      metadata: {...request.metadata, approvedBy: ownerId, settlement: "owner-controlled-wallet-required"},
    };
    this.state.balances[request.asset] = nextBalance;
    this.state.entries.push(entry);
    request.status = "approved";
    this.persist();
    return {request, entry};
  }

  recordVerifiedMarket(quote: MarketQuote): void {
    if (!isVerifiableQuote(quote)) throw new Error("Market observation is not verifiable");
    const asset = quote.base;
    if (asset === "NSAT") throw new Error("NSAT remains Unpriced until a real market is verified");
    this.state.market[asset] = {status: "Verified", source: quote.source, checkedAt: quote.observedAt};
    this.persist();
  }
}
