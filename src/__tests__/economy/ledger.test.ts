import {describe, expect, it} from "vitest";
import {NsatEconomy} from "../../economy/ledger.js";
import type {AutomatonDatabase} from "../../types.js";

function fakeDb(): AutomatonDatabase {
  const values = new Map<string, string>();
  return {
    getKV: (key) => values.get(key),
    setKV: (key, value) => void values.set(key, value),
  } as unknown as AutomatonDatabase;
}

describe("NSAT economy ledger", () => {
  it("starts Unpriced and requires owner approval", () => {
    const economy = new NsatEconomy(fakeDb(), {ownerIds: ["owner"]});
    expect(economy.snapshot().accountingAsset).toBe("NSAT");
    expect(economy.snapshot().market.NSAT.status).toBe("Unpriced");
    const request = economy.requestRevenue(10, "service-1");
    expect(() => economy.approve(request.id, "agent")).toThrow("Owner approval required");
    economy.approve(request.id, "owner");
    expect(economy.balance("NSAT")).toBe(10);
  });

  it("never invents a NSAT market price", () => {
    const economy = new NsatEconomy(fakeDb());
    expect(() => economy.recordVerifiedMarket({
      base: "NSAT", quote: "USDC", price: "1", source: "https://market.example", observedAt: new Date().toISOString(), liquidity: {status: "verified", notional: "1"},
    })).toThrow("remains Unpriced");
  });

  it("rejects expenses that exceed the budget", () => {
    const economy = new NsatEconomy(fakeDb(), {ownerIds: ["owner"]});
    const request = economy.request({type: "expense", asset: "NSAT", amount: 1, reference: "compute"});
    expect(() => economy.approve(request.id, "owner")).toThrow("Insufficient");
  });

  it("refreshes only verifiable crypto markets and keeps NSAT Unpriced", async () => {
    const observedAt = new Date().toISOString();
    const economy = new NsatEconomy(fakeDb(), {
      marketAdapter: {
        name: "test-read-only",
        getQuote: async (base, quote) => ({
          base,
          quote,
          price: base === "BTC" ? "100" : "10",
          source: "https://market.example/quote",
          observedAt,
          liquidity: {status: "verified", notional: "1000"},
        }),
        getLiquidity: async () => ({status: "verified", notional: "1000"}),
      },
    });

    const quotes = await economy.refreshMarketObservations();

    expect(quotes).toHaveLength(2);
    expect(economy.snapshot().market.BTC.status).toBe("Verified");
    expect(economy.snapshot().market.ETH.status).toBe("Verified");
    expect(economy.snapshot().market.NSAT.status).toBe("Unpriced");
  });
});
