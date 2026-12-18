import { describe, expect, it } from "vitest";
import {
  filterWorkerToolCatalog,
  getLocalWorkerCommandBlock,
  validateWorkerCompletion,
} from "../../agent/worker-security.js";
import type { AutomatonTool } from "../../types.js";
import type { TaskNode, TaskResult } from "../../orchestration/task-graph.js";

const tool = (name: string): AutomatonTool => ({
  name,
  description: name,
  category: "system",
  riskLevel: "safe",
  parameters: { type: "object", properties: {} },
  execute: async () => "ok",
});

const task = (overrides: Partial<TaskNode> = {}): TaskNode => ({
  id: "task-1",
  parentId: null,
  goalId: "goal-1",
  title: "Implement a small improvement",
  description: "Implement and test a small improvement",
  status: "running",
  assignedTo: null,
  agentRole: "executor",
  priority: 50,
  dependencies: [],
  result: null,
  metadata: {
    estimatedCostCents: 0,
    actualCostCents: 0,
    maxRetries: 1,
    retryCount: 0,
    timeoutMs: 60_000,
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
  },
  ...overrides,
});

const success = (output: string): TaskResult => ({
  success: true,
  output,
  artifacts: [],
  costCents: 0,
  duration: 1,
});

describe("local worker security", () => {
  it("filters high-impact tools in local-only mode", () => {
    const filtered = filterWorkerToolCatalog(
      [tool("git_status"), tool("git_push"), tool("switch_model"), tool("self_upgrade"), tool("x402_fetch"), tool("read_file")],
      true,
    );
    expect(filtered.map((item) => item.name)).toEqual(["git_status", "read_file"]);
  });

  it("blocks external mutation commands but permits read-only research", () => {
    expect(getLocalWorkerCommandBlock("curl -fsS https://example.org", true)).toBeNull();
    expect(getLocalWorkerCommandBlock("git push origin main", true)).toContain("blocked");
    expect(getLocalWorkerCommandBlock("curl -X POST https://example.org", true)).toContain("blocked");
    expect(getLocalWorkerCommandBlock("npm install -g yarn", true)).toContain("blocked");
  });

  it("blocks shell paths outside the explicit workspace allowlist", () => {
    const root = "/Users/example/Desktop/automaton";
    expect(getLocalWorkerCommandBlock("printf x > /Users/example/package.json", true, [root])).toContain("outside");
    expect(getLocalWorkerCommandBlock("cd ../ && touch escaped.txt", true, [root])).toContain("relative paths");
    expect(getLocalWorkerCommandBlock(`printf x > ${root}/notes.txt`, true, [root])).toBeNull();
  });

  it("rejects false success when an implementation worker reports no work", () => {
    const result = validateWorkerCompletion(task(), success("No changes made; tests were not run."));
    expect(result.success).toBe(false);
    expect(result.output).toContain("Verification failed");
  });

  it("allows a research task to complete without a code diff", () => {
    const result = validateWorkerCompletion(
      task({
        title: "Review current codebase",
        description: "Read-only analysis and findings",
        agentRole: "researcher",
      }),
      success("No files were modified; findings were recorded."),
    );
    expect(result.success).toBe(true);
  });

  it("rejects a test task without successful test evidence", () => {
    const result = validateWorkerCompletion(
      task({
        title: "Run unit tests",
        description: "Run the test suite and report results",
        agentRole: "tester",
      }),
      success("Completed initial setup. yarn: command not found."),
    );
    expect(result.success).toBe(false);
  });

  it("rejects a test task when the shell reports a missing command or path", () => {
    const result = validateWorkerCompletion(
      task({
        title: "Validate the implementation",
        description: "Run the repository test suite and report results",
        agentRole: "tester",
      }),
      success("/bin/sh: yarn: No such file or directory\nTest run aborted."),
    );
    expect(result.success).toBe(false);
  });
});
