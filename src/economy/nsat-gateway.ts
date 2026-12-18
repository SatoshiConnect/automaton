export const NSAT_MAINNET_IDENTITY = "NSAT Mainnet ; October 2026 ; bc3098829fffc717";

export interface NsatAccountObservation {
  accountId: string;
  status: "exact" | "missing" | "unavailable";
  balance128: string | null;
  sequence: string | null;
  observedAt: string;
  network: string | null;
}

/** Read-only client for the existing SatoshiCore wallet gateway. */
export class NsatGatewayReadOnly {
  readonly baseUrl: string;
  readonly expectedNetworkId: string;

  constructor(baseUrl: string, expectedNetworkId = NSAT_MAINNET_IDENTITY) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.expectedNetworkId = expectedNetworkId;
  }

  private async get(path: string): Promise<Record<string, unknown>> {
    const response = await fetch(`${this.baseUrl}${path}`, {signal: AbortSignal.timeout(10_000)});
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `NSAT gateway HTTP ${response.status}`);
    return body;
  }

  async networkStatus(): Promise<{ok: boolean; network: string | null; ledger: unknown}> {
    const body = await this.get("/api/v1/network/status");
    const network = typeof body.network === "string" ? body.network : null;
    return {ok: network === this.expectedNetworkId && body.gateway === "ok", network, ledger: body.ledger ?? null};
  }

  async account(accountId: string): Promise<NsatAccountObservation> {
    if (!/^G[A-Z2-7]{55}$/.test(accountId)) throw new Error("NSAT account must be a valid 56-character G-address");
    const observedAt = new Date().toISOString();
    const status = await this.networkStatus();
    if (!status.ok) return {accountId, status: "unavailable", balance128: null, sequence: null, observedAt, network: status.network};
    const body = await this.get(`/api/v1/account?acc=${encodeURIComponent(accountId)}`);
    if (body.status === "not_found") return {accountId, status: "missing", balance128: null, sequence: null, observedAt, network: status.network};
    const balance = body.balance128 ?? body.balance;
    const balance128 = typeof balance === "string" && /^\d+$/.test(balance) ? balance : null;
    const sequence = body.seqnum === undefined || body.seqnum === null ? null : String(body.seqnum);
    return {accountId, status: balance128 === null ? "unavailable" : "exact", balance128, sequence, observedAt, network: status.network};
  }
}
