import { afterEach, describe, expect, it } from "vitest";
import { getActiveGoals, updateGoalStatus } from "../../state/database.js";
import {
  beginSelfUpgrade,
  buildSelfUpgradeDescription,
  isSelfUpgradeProtectedPath,
  readSelfUpgradeState,
} from "../../self-mod/self-upgrade.js";
import { createInMemoryDb } from "../orchestration/test-db.js";

describe("self-upgrade controller", () => {
  afterEach(() => {
    delete process.env.NSAT_ALLOWED_EDIT_ROOTS;
  });

  it("queues one bounded development upgrade and rejects duplicates", () => {
    const db = createInMemoryDb();
    const first = beginSelfUpgrade(db, "Improve task evidence", ["/tmp/automaton"]);
    const second = beginSelfUpgrade(db, "Improve task evidence again", ["/tmp/automaton"]);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(first.state.lane).toBe("development");
    expect(first.state.status).toBe("queued");
    expect(getActiveGoals(db)).toHaveLength(1);
    expect(readSelfUpgradeState(db)?.goalId).toBe(first.state.goalId);
    db.close();
  });

  it("allows a new cycle after the previous goal fails", () => {
    const db = createInMemoryDb();
    const first = beginSelfUpgrade(db, "Improve tests", ["/tmp/automaton"]);
    updateGoalStatus(db, first.state.goalId, "failed");

    const second = beginSelfUpgrade(db, "Improve observability", ["/tmp/automaton"]);

    expect(second.created).toBe(true);
    expect(second.state.goalId).not.toBe(first.state.goalId);
    db.close();
  });

  it("protects identity, policy, and security infrastructure paths", () => {
    expect(isSelfUpgradeProtectedPath("config.json")).toBe(true);
    expect(isSelfUpgradeProtectedPath("src/self-mod/code.ts")).toBe(true);
    expect(isSelfUpgradeProtectedPath("src/agent/policy-engine.ts")).toBe(true);
    expect(isSelfUpgradeProtectedPath("src/economy/coinbase-adapter.ts")).toBe(false);
  });

  it("builds a prompt with explicit evidence and no-asset constraints", () => {
    const description = buildSelfUpgradeDescription("Improve dashboard evidence", ["/tmp/automaton"]);
    expect(description).toContain("typecheck, tests, security checks, and build");
    expect(description).toContain("Never submit a real asset transaction");
    expect(description).toContain("/tmp/automaton");
  });

  it("rejects empty and oversized objectives", () => {
    const db = createInMemoryDb();
    expect(() => beginSelfUpgrade(db, "   ", ["/tmp/automaton"])).toThrow("cannot be empty");
    expect(() => beginSelfUpgrade(db, "x".repeat(501), ["/tmp/automaton"])).toThrow("exceeds");
    db.close();
  });
});
