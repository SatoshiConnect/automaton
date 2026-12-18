import { afterEach, describe, expect, it } from "vitest";
import { ensureAutonomousBacklogGoal } from "../../orchestration/autonomous-backlog.js";
import { getActiveGoals, getTasksByGoal } from "../../state/database.js";
import { createInMemoryDb } from "./test-db.js";

describe("autonomous backlog", () => {
  afterEach(() => {
    delete process.env.NSAT_AUTONOMOUS_BACKLOG;
  });

  it("creates only one bounded goal when the queue is idle", () => {
    const db = createInMemoryDb();
    const first = ensureAutonomousBacklogGoal(db, ["/tmp/automaton", "/tmp/nsat-chat"]);
    const second = ensureAutonomousBacklogGoal(db, ["/tmp/automaton", "/tmp/nsat-chat"]);

    expect(first.status).toBe("created");
    expect(second.status).toBe("active");
    expect(getActiveGoals(db).length).toBe(1);
    expect(getTasksByGoal(db, first.status === "created" ? first.goalId : "").length).toBe(0);
    db.close();
  });

  it("does not create a goal when disabled", () => {
    const db = createInMemoryDb();
    process.env.NSAT_AUTONOMOUS_BACKLOG = "0";
    expect(ensureAutonomousBacklogGoal(db, ["/tmp/automaton"]).status).toBe("disabled");
    expect(getActiveGoals(db)).toHaveLength(0);
    db.close();
  });
});
