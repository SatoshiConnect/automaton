import path from "node:path";
import type { AutomatonTool } from "../types.js";
import type { TaskNode, TaskResult } from "../orchestration/task-graph.js";
import { normalizeWorkspaceRoots } from "./workspace-roots.js";

/** Tools that may not be exposed to local workers even when the host registry contains them. */
export const LOCAL_ONLY_BLOCKED_TOOLS = new Set([
  "transfer_credits",
  "topup_credits",
  "fund_child",
  "x402_fetch",
  "register_domain",
  "manage_dns",
  "register_erc8004",
  "send_message",
  "message_child",
  "spawn_child",
  "start_child",
  "create_sandbox",
  "delete_sandbox",
  "expose_port",
  "remove_port",
  "git_push",
  "switch_model",
  "self_upgrade",
  "install_mcp_server",
  "install_skill",
  "install_skill_from_url",
  "update_genesis_prompt",
  "update_agent_card",
  "modify_heartbeat",
  "distress_signal",
  "prune_dead_children",
  "give_feedback",
]);

export function filterWorkerToolCatalog(
  tools: readonly AutomatonTool[],
  localOnly: boolean,
): AutomatonTool[] {
  if (!localOnly) return [...tools];
  return tools.filter((tool) => !LOCAL_ONLY_BLOCKED_TOOLS.has(tool.name));
}

export function getLocalWorkerCommandBlock(
  command: string,
  localOnly: boolean,
  allowedRoots: readonly string[] = [process.cwd()],
): string | null {
  if (!localOnly) return null;

  const roots = normalizeWorkspaceRoots(allowedRoots);
  const relativeEscape = /(?:^|[\s"'=><(])(?:\.\.\/|\.\.\\|\.\.\s|\.\.?\/)/;
  if (relativeEscape.test(command) || /\b(?:cd|pushd)\s+\.\.?(?:\s|$|[;&|])/i.test(command)) {
    return "relative paths that can escape the workspace are blocked for local-only workers";
  }

  const homePath = /(?:^|[\s"'=><(])(?:~\/|\$HOME(?:\/|\\))/;
  if (homePath.test(command)) {
    return "home-directory paths are blocked for local-only workers; use an authorized workspace root";
  }

  const absolutePathPattern = /(?:^|[\s"'=><(])((?:\/)[^\s"';&|()<>]+)/g;
  for (const match of command.matchAll(absolutePathPattern)) {
    const candidate = match[1]?.replace(/[),.;]+$/g, "");
    if (!candidate || candidate === "/") continue;
    const resolved = path.resolve(candidate);
    const insideWorkspace = roots.some(
      (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
    );
    if (!insideWorkspace) {
      return `absolute path "${candidate}" is outside the local worker workspace allowlist`;
    }
  }

  const patterns: Array<[RegExp, string]> = [
    [/\bgit\s+push\b/i, "git push is blocked for local-only workers"],
    [/\b(?:gh|hub)\s+(?:pr|issue|release|workflow)\b/i, "GitHub mutation commands are blocked for local-only workers"],
    [/\bnpm\s+publish\b/i, "package publishing is blocked for local-only workers"],
    [/\b(?:docker\s+push|vercel\s+(?:deploy|--prod)|flyctl\s+deploy|netlify\s+deploy)\b/i, "deployment commands are blocked for local-only workers"],
    [/\b(?:npm|pnpm|yarn|pip)\s+(?:install|add)\b.*(?:-g|--global)\b/i, "global package installation is blocked for local-only workers"],
    [/\b(?:brew\s+install|corepack\s+enable)\b/i, "host-level package manager changes are blocked for local-only workers"],
    [/\b(?:ssh|scp|sftp|rsync)\b/i, "remote shell and file-copy commands are blocked for local-only workers"],
    [/\blaunchctl\b/i, "service installation and control are blocked for local-only workers"],
    [/(?:curl|wget)\b.*(?:\s-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE)|\s(?:-d|--data(?:[-=]|\s)))/i, "HTTP mutation requests are blocked for local-only workers"],
    [/\b(?:rm|rmdir|shred|truncate|diskutil|mkfs|dd)\b/i, "destructive filesystem commands are blocked for local-only workers"],
    [/(?:cat|head|tail|sed|awk|grep|less|more)\b.*(?:\.automaton|nsat-signer\.enc|Library\/Keychains|\.ssh|\.gnupg|\.env(?:\b|$))/i, "credential and private configuration reads are blocked"],
  ];

  for (const [pattern, reason] of patterns) {
    if (pattern.test(command)) return reason;
  }
  return null;
}

/**
 * Prevent a model from marking a clearly unfinished implementation task as
 * successful merely by calling task_done. This is intentionally conservative:
 * research and documentation tasks may complete without a code diff.
 */
export function validateWorkerCompletion(task: TaskNode, result: TaskResult): TaskResult {
  if (!result.success) return result;

  const text = `${task.title}\n${task.description}\n${result.output}`.toLowerCase();
  const negativeEvidence = /(?:no (?:files?|code|changes?|tests?) (?:were )?(?:modified|made|run)|unable to proceed|loop detected|could not complete|not possible|not run)/i.test(text);
  const failedEvidence = /(?:command not found|no such file or directory|enoent|\/bin\/sh:|fatal:|\berror\b|\bfailed\b|no tests?)/i.test(result.output);
  const role = (task.agentRole ?? "").toLowerCase();
  const implementationTask = /(?:implement|improve|fix|refactor|add|patch|build)/i.test(`${task.title} ${task.description}`)
    && /(?:executor|developer|engineer|debugger|architect|tester)/i.test(role);
  const testTask = /(?:test|validate|verification)/i.test(`${task.title} ${task.description}`);
  const implementationEvidence = /(?:modified|created|patched|changed|implemented|updated|added)/i.test(result.output);
  const testEvidence = /(?:passed|pass(?:ed)?\b|vitest|jest|pytest|cargo test|pnpm (?:test|run test)|npm (?:test|run test)|all tests)/i.test(result.output);

  if (
    (implementationTask && (negativeEvidence || !implementationEvidence))
    || (testTask && (negativeEvidence || failedEvidence || !testEvidence))
  ) {
    return {
      ...result,
      success: false,
      output: `Verification failed: worker reported insufficient evidence for task "${task.title}". ${result.output}`,
    };
  }

  return result;
}
