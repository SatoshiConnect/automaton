import path from "node:path";

const ROOT_SEPARATOR = ",";

/**
 * Resolve the exact filesystem roots that local workers may inspect or edit.
 *
 * The environment variable is deliberately comma-separated instead of using
 * `path.delimiter`: a colon is a valid character in some URLs and makes
 * configuration harder to audit. Empty entries are ignored and the first root
 * remains the base for relative paths.
 */
export function getConfiguredWorkspaceRoots(defaultRoot = process.cwd()): string[] {
  const configured = process.env.NSAT_ALLOWED_EDIT_ROOTS
    ?.split(ROOT_SEPARATOR)
    .map((entry) => entry.trim())
    .filter(Boolean);

  return normalizeWorkspaceRoots(configured && configured.length > 0 ? configured : [defaultRoot]);
}

export function normalizeWorkspaceRoots(roots: readonly string[]): string[] {
  const normalized = roots
    .map((root) => root.trim())
    .filter(Boolean)
    .map((root) => path.resolve(root));

  return [...new Set(normalized.length > 0 ? normalized : [path.resolve(process.cwd())])];
}

/**
 * Confine a path to one of the explicitly allowlisted roots.
 * Relative paths are resolved against the first root; absolute paths must be
 * inside one of the roots. This keeps multi-repository workspaces explicit.
 */
export function confineToWorkspace(
  filePath: string,
  allowedRoots: readonly string[],
): string | { error: string } {
  const roots = normalizeWorkspaceRoots(allowedRoots);
  const primaryRoot = roots[0];
  const expanded = filePath.startsWith("~")
    ? path.join(primaryRoot, filePath.slice(1))
    : filePath;
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(primaryRoot, expanded);
  const allowed = roots.some(
    (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
  );

  if (!allowed) {
    return {
      error: `Blocked: path "${filePath}" resolves outside workspace allowlist (${roots.join(", ")})`,
    };
  }

  return resolved;
}
