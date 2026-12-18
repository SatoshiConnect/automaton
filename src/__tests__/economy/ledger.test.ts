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
});
