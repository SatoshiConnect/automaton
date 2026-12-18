import { describe, expect, it } from "vitest";
import { confineToWorkspace, normalizeWorkspaceRoots } from "../../agent/workspace-roots.js";

describe("workspace root allowlist", () => {
  it("normalizes and de-duplicates exact roots", () => {
    expect(normalizeWorkspaceRoots(["/tmp/nsat-a", "/tmp/nsat-a", "/tmp/nsat-b"])).toEqual([
      "/tmp/nsat-a",
      "/tmp/nsat-b",
    ]);
  });

  it("allows paths within any configured repository", () => {
    expect(confineToWorkspace("/tmp/nsat-chat/src/server.js", ["/tmp/automaton", "/tmp/nsat-chat"])).toBe(
      "/tmp/nsat-chat/src/server.js",
    );
  });

  it("resolves relative paths against the primary repository", () => {
    expect(confineToWorkspace("src/index.ts", ["/tmp/automaton", "/tmp/nsat-chat"])).toBe(
      "/tmp/automaton/src/index.ts",
    );
  });

  it("blocks traversal and unrelated absolute paths", () => {
    expect(confineToWorkspace("../secrets.txt", ["/tmp/automaton", "/tmp/nsat-chat"])).toMatchObject({
      error: expect.stringContaining("outside workspace"),
    });
    expect(confineToWorkspace("/Users/other/secrets.txt", ["/tmp/automaton", "/tmp/nsat-chat"])).toMatchObject({
      error: expect.stringContaining("outside workspace"),
    });
  });
});
