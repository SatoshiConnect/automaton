import { describe, expect, it, vi } from "vitest";
import { CoinGeckoReadOnlyAdapter } from "../../economy/coingecko-adapter.js";
import { isVerifiableQuote } from "../../economy/exchange-adapter.js";

function response(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers: { "content-type": "application/json" },
  });
}

describe("CoinGecko read-only adapter", () => {
  it("reads a fresh BTC/USDC price and verified 24h volume", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fetchImpl = vi.fn().mockResolvedValue(response({
      bitcoin: {
        usdc: 100_000,
        usdc_24h_vol: 2_000_000,
        last_updated_at: now,
      },
    }));
    const adapter = new CoinGeckoReadOnlyAdapter({ fetchImpl });

    const quote = await adapter.getQuote("BTC", "USDC");

    expect(quote?.base).toBe("BTC");
    expect(quote?.quote).toBe("USDC");
    expect(quote?.price).toBe("100000");
    expect(quote?.liquidity).toEqual({ status: "verified", notional: "2000000" });
    expect(quote && isVerifiableQuote(quote)).toBe(true);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("vs_currencies=usdc");
  });

  it("does not invent NSAT or fiat quotes", async () => {
    const fetchImpl = vi.fn();
    const adapter = new CoinGeckoReadOnlyAdapter({ fetchImpl });

    await expect(adapter.getQuote("NSAT" as never, "USDC")).resolves.toBeNull();
    await expect(adapter.getQuote("BTC", "ETH")).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns an unverified quote when volume is absent", async () => {
    const now = Math.floor(Date.now() / 1000);
    const adapter = new CoinGeckoReadOnlyAdapter({
      fetchImpl: vi.fn().mockResolvedValue(response({
        ethereum: { usdc: 3_000, last_updated_at: now },
      })),
    });

    const quote = await adapter.getQuote("ETH", "USDC");

    expect(quote?.liquidity).toEqual({ status: "unavailable" });
    expect(quote && isVerifiableQuote(quote)).toBe(false);
    await expect(adapter.getLiquidity("ETH")).resolves.toEqual({ status: "unavailable" });
  });

  it("rejects stale observations and non-official endpoints", async () => {
    expect(() => new CoinGeckoReadOnlyAdapter({ baseUrl: "http://127.0.0.1:8787" })).toThrow("official HTTPS API hosts");

    const stale = Math.floor((Date.now() - 11 * 60_000) / 1000);
    const adapter = new CoinGeckoReadOnlyAdapter({
      fetchImpl: vi.fn().mockResolvedValue(response({
        bitcoin: { usdc: 100_000, usdc_24h_vol: 1, last_updated_at: stale },
      })),
    });

    await expect(adapter.getQuote("BTC", "USDC")).resolves.toBeNull();
  });

  it("treats upstream HTTP failures as unavailable", async () => {
    const adapter = new CoinGeckoReadOnlyAdapter({
      fetchImpl: vi.fn().mockResolvedValue(response({}, false)),
    });

    await expect(adapter.getQuote("BTC", "USDC")).resolves.toBeNull();
  });
});
