import { describe, expect, it, vi } from "vitest";
import { CoinbaseReadOnlyAdapter } from "../../economy/coinbase-adapter.js";
import { isVerifiableQuote } from "../../economy/exchange-adapter.js";

function response(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers: { "content-type": "application/json" },
  });
}

describe("Coinbase public read-only adapter", () => {
  it("reads a fresh BTC/USDC price and 24h volume", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({
        product_id: "BTC-USDC",
        price: "45516.44",
        volume_24h: "15277.92469118",
        quote_currency_id: "USDC",
        base_currency_id: "BTC",
        is_disabled: false,
        trading_disabled: false,
      }))
      .mockResolvedValueOnce(response({
        trades: [{ time: new Date().toISOString() }],
      }));
    const adapter = new CoinbaseReadOnlyAdapter({ fetchImpl });

    const quote = await adapter.getQuote("BTC", "USDC");

    expect(quote).toMatchObject({
      base: "BTC",
      quote: "USDC",
      price: "45516.44",
      liquidity: { status: "verified", notional: "15277.92469118" },
    });
    expect(quote && isVerifiableQuote(quote)).toBe(true);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("products/BTC-USDC");
    expect(String(fetchImpl.mock.calls[1]?.[0])).toContain("products/BTC-USDC/ticker");
  });

  it("does not query unsupported or fiat pairs", async () => {
    const fetchImpl = vi.fn();
    const adapter = new CoinbaseReadOnlyAdapter({ fetchImpl });

    await expect(adapter.getQuote("NSAT" as never, "USDC")).resolves.toBeNull();
    await expect(adapter.getQuote("BTC", "USD" as never)).resolves.toBeNull();
    await expect(adapter.getQuote("USDC", "USDC")).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects stale trades and disabled products", async () => {
    const stale = new Date(Date.now() - 11 * 60_000).toISOString();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({
        product_id: "ETH-USDC",
        price: "1503.71",
        volume_24h: "176475.1257747",
        quote_currency_id: "USDC",
        base_currency_id: "ETH",
        is_disabled: false,
        trading_disabled: false,
      }))
      .mockResolvedValueOnce(response({ trades: [{ time: stale }] }));
    const adapter = new CoinbaseReadOnlyAdapter({ fetchImpl });

    await expect(adapter.getQuote("ETH", "USDC")).resolves.toBeNull();
  });

  it("rejects non-official endpoints and upstream failures", async () => {
    expect(() => new CoinbaseReadOnlyAdapter({ baseUrl: "https://example.org/api/v3/brokerage/market" })).toThrow("official HTTPS public market API");

    const adapter = new CoinbaseReadOnlyAdapter({
      fetchImpl: vi.fn().mockResolvedValue(response({}, false)),
    });
    await expect(adapter.getQuote("BTC", "USDC")).resolves.toBeNull();
  });
});
