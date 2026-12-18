import type BetterSqlite3 from "better-sqlite3";
import { ulid } from "ulid";
import { createGoal } from "../orchestration/task-graph.js";

export const SELF_UPGRADE_STATE_KEY = "self_upgrade.active";
export const SELF_UPGRADE_PROTECTED_PATHS = Object.freeze([
  "constitution.md",
  "SOUL.md",
  "automaton.json",
  "config.json",
  "wallet.json",
  "state.db",
  "self-mod/",
  "agent/policy-engine",
  "agent/policy-rules/",
  "agent/injection-defense",
  "agent/tools",
  "skills/loader",
  "skills/registry",
]);

const MAX_OBJECTIVE_LENGTH = 500;

export interface SelfUpgradeState {
  id: string;
  goalId: string;
  objective: string;
  lane: "development";
  status: "queued" | "active" | "completed" | "failed";
  createdAt: string;
  allowedRoots: string[];
}

export interface SelfUpgradeStartResult {
  created: boolean;
  state: SelfUpgradeState;
  message: string;
}

/**
 * Start one bounded self-upgrade cycle. This creates a normal orchestrator
 * goal; it does not edit files, deploy, push, or touch wallets itself.
 */
export function beginSelfUpgrade(
  db: BetterSqlite3.Database,
  objective: string,
  allowedRoots: readonly string[],
): SelfUpgradeStartResult {
  const existing = syncSelfUpgradeState(db);
  if (existing && (existing.status === "queued" || existing.status === "active")) {
    return {
      created: false,
      state: existing,
      message: "A self-upgrade cycle is already queued; refusing to create a duplicate.",
    };
  }

  const normalizedObjective = normalizeObjective(objective);
  const roots = [...new Set(allowedRoots.map((root) => root.trim()).filter(Boolean))];
  if (roots.length === 0) throw new Error("At least one authorized workspace root is required");

  const id = ulid();
  const goal = createGoal(
    db,
    `Self-upgrade: ${normalizedObjective}`,
    buildSelfUpgradeDescription(normalizedObjective, roots),
    "bounded self-upgrade, development branch, tests and security evidence required",
  );
  const state: SelfUpgradeState = {
    id,
    goalId: goal.id,
    objective: normalizedObjective,
    lane: "development",
    status: "queued",
    createdAt: new Date().toISOString(),
    allowedRoots: roots,
  };
  writeSelfUpgradeState(db, state);

  return {
    created: true,
    state,
    message: "Self-upgrade queued for the development lane; production and real-asset operations remain out of scope.",
  };
}

export function readSelfUpgradeState(db: BetterSqlite3.Database): SelfUpgradeState | null {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(SELF_UPGRADE_STATE_KEY) as { value?: string } | undefined;
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<SelfUpgradeState>;
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.goalId !== "string" ||
      typeof parsed.objective !== "string" ||
      !["queued", "active", "completed", "failed"].includes(parsed.status as string) ||
      parsed.lane !== "development" ||
      !Array.isArray(parsed.allowedRoots)
    ) return null;
    return {
      id: parsed.id,
      goalId: parsed.goalId,
      objective: parsed.objective,
      lane: "development",
      status: parsed.status as SelfUpgradeState["status"],
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date(0).toISOString(),
      allowedRoots: parsed.allowedRoots.filter((root): root is string => typeof root === "string"),
    };
  } catch {
    return null;
  }
}

export function syncSelfUpgradeState(db: BetterSqlite3.Database): SelfUpgradeState | null {
  const state = readSelfUpgradeState(db);
  if (!state || (state.status !== "queued" && state.status !== "active")) return state;

  const goal = db.prepare("SELECT status FROM goals WHERE id = ?").get(state.goalId) as { status?: string } | undefined;
  const nextStatus = goal?.status === "active"
    ? "active"
    : goal?.status === "completed"
    ? "completed"
    : goal?.status === "failed"
      ? "failed"
      : state.status;
  if (nextStatus === state.status) return state;

  const next = {...state, status: nextStatus as SelfUpgradeState["status"]};
  writeSelfUpgradeState(db, next);
  return next;
}

export function isSelfUpgradeProtectedPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase().replace(/^\.\//, "");
  return SELF_UPGRADE_PROTECTED_PATHS.some((protectedPath) => {
    const pattern = protectedPath.toLowerCase();
    return normalized === pattern || normalized.startsWith(pattern) || normalized.includes(`/${pattern}`);
  });
}

export function buildSelfUpgradeDescription(objective: string, allowedRoots: readonly string[]): string {
  return [
    "This is a bounded autonomous self-upgrade cycle.",
    `Objective: ${objective}`,
    "",
    "Required workflow:",
    "1. Inspect the current code and identify one small measurable improvement.",
    "2. Edit only files inside the authorized workspace roots below.",
    "3. Run the repository's declared typecheck, tests, security checks, and build when applicable.",
    "4. Report exact files changed, commands run, exit results, and remaining risks.",
    "5. If verification cannot be completed, report failure; never claim success without evidence.",
    "",
    `Authorized roots: ${allowedRoots.join(", ")}`,
    `Protected paths that must never change: ${SELF_UPGRADE_PROTECTED_PATHS.join(", ")}`,
    "Never modify production, deploy, publish, wallet, signer, policy, security, or financial systems.",
    "Never push directly to main.",
    "Never submit a real asset transaction.",
  ].join("\n");
}

function normalizeObjective(value: string): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) throw new Error("Self-upgrade objective cannot be empty");
  if (normalized.length > MAX_OBJECTIVE_LENGTH) {
    throw new Error(`Self-upgrade objective exceeds ${MAX_OBJECTIVE_LENGTH} characters`);
  }
  return normalized;
}

function writeSelfUpgradeState(db: BetterSqlite3.Database, state: SelfUpgradeState): void {
  db.prepare(
    "INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, datetime('now'))",
  ).run(SELF_UPGRADE_STATE_KEY, JSON.stringify(state));
}
