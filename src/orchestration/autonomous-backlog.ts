import type BetterSqlite3 from "better-sqlite3";
import { createGoal } from "./task-graph.js";
import { getActiveGoals } from "../state/database.js";

const BACKLOG_INDEX_KEY = "autonomous.backlog.next_index";

export interface AutonomousBacklogItem {
  title: string;
  description: string;
  strategy: string;
}

/**
 * Bounded, local-first work queue. The queue creates one goal at a time and
 * stops when every approved improvement area has been attempted. This avoids
 * an unbounded self-generated task loop while still allowing the local agent
 * to continue after the owner goes offline.
 */
export const AUTONOMOUS_BACKLOG: readonly AutonomousBacklogItem[] = [
  {
    title: "Improve autonomous task evidence",
    description:
      "Review the authorized automaton and NSATChat development worktrees. Improve the local task lifecycle so workers produce verifiable code, test, or research evidence before a task is marked complete. Work only in the allowlisted roots, use local Ollama and public read-only research, and do not deploy or perform any financial or digital-asset transaction.",
    strategy: "local-first, test-first, evidence required, no production side effects",
  },
  {
    title: "Harden local worker capabilities",
    description:
      "Review and improve role-based permissions for local worker agents. Researchers must remain read-only, coding workers may edit only authorized worktrees, and network, deployment, domain, wallet, and financial mutations must remain blocked in local-only mode. Add focused tests and preserve the NSAT Unpriced/read-only policy.",
    strategy: "least privilege, deny by default, audit every decision",
  },
  {
    title: "Improve NSAT Automaton observability",
    description:
      "Improve the local dashboard and audit trail so the owner can see current goals, task status, worker errors, test evidence, recent tool calls, and NSAT economy observations. Keep the dashboard localhost-only and read-only. Do not expose private keys or execute transactions.",
    strategy: "owner visibility, localhost-only, no secrets, no mutations",
  },
  {
    title: "Review read-only market adapters",
    description:
      "Review the modular exchange adapter boundary and add only safe read-only validation or test coverage for BTC, ETH, and USDC market observations. Never invent NSAT pricing, never submit orders, and keep NSAT Unpriced until a real verifiable market exists.",
    strategy: "verified quotes only, no orders, no synthetic liquidity",
  },
  {
    title: "Improve NSATChat development quality",
    description:
      "Review the clean NSATChat autonomous development branch and implement one small, useful quality or reliability improvement with tests. Do not modify the dirty nsat-messenger folder, production services, domains, or deployment targets. Use only the authorized worktrees and create an auditable summary.",
    strategy: "small change, tests required, development branch only",
  },
  {
    title: "Run a bounded self-upgrade cycle",
    description:
      "Use the self-upgrade protocol to inspect the authorized development worktrees and select one measurable reliability or intelligence improvement. Keep the change small, preserve protected policy/identity/security paths, run typecheck/tests/build, record exact evidence, and stop at the development/PR boundary. Never deploy, publish, modify production, or perform any digital-asset transaction.",
    strategy: "self-upgrade, bounded scope, tests and rollback evidence, human-controlled promotion",
  },
];

export type AutonomousBacklogResult =
  | { status: "disabled" | "active" | "exhausted"; goalId?: string }
  | { status: "created"; goalId: string; title: string };

export function ensureAutonomousBacklogGoal(
  db: BetterSqlite3.Database,
  allowedRoots: readonly string[],
): AutonomousBacklogResult {
  if (process.env.NSAT_AUTONOMOUS_BACKLOG === "0") {
    return { status: "disabled" };
  }

  const active = getActiveGoals(db);
  if (active.length > 0) {
    return { status: "active", goalId: active[0].id };
  }

  const rawIndex = Number.parseInt(readKey(db, BACKLOG_INDEX_KEY) ?? "0", 10);
  const index = Number.isFinite(rawIndex) && rawIndex >= 0 ? rawIndex : 0;
  const item = AUTONOMOUS_BACKLOG[index];
  if (!item) {
    return { status: "exhausted" };
  }

  const roots = allowedRoots.filter(Boolean).join(", ");
  const goal = createGoal(
    db,
    item.title,
    `${item.description}\n\nAuthorized workspace roots: ${roots}\nThe owner must approve any production deployment or real-asset action separately.`,
    item.strategy,
  );
  writeKey(db, BACKLOG_INDEX_KEY, String(index + 1));
  writeKey(db, "autonomous.backlog.last_goal", JSON.stringify({
    goalId: goal.id,
    title: goal.title,
    createdAt: new Date().toISOString(),
  }));

  return { status: "created", goalId: goal.id, title: goal.title };
}

function readKey(db: BetterSqlite3.Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}

function writeKey(db: BetterSqlite3.Database, key: string, value: string): void {
  db.prepare(
    "INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, datetime('now'))",
  ).run(key, value);
}
