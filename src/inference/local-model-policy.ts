import type { ModelStrategyConfig } from "../types.js";

const DEFAULT_PRIMARY_MODELS = ["qwen2.5:7b", "qwen2.5:3b"] as const;
const DEFAULT_FALLBACK_MODELS = ["qwen2.5:3b", "qwen2.5:7b"] as const;

export interface LocalModelPolicyInput {
  installedModelIds: readonly string[];
  strategy: ModelStrategyConfig;
  configuredPrimaryModel?: string;
  environment?: NodeJS.ProcessEnv;
}

export interface LocalModelPolicyResult {
  primaryModel: string;
  lowComputeModel: string;
  criticalModel: string;
  changed: boolean;
  reason: string;
}

/** Select only models discovered from the local Ollama instance. */
export function resolveLocalModelPolicy(
  input: LocalModelPolicyInput,
): LocalModelPolicyResult {
  const installed = new Set(input.installedModelIds);
  const env = input.environment ?? process.env;
  const explicitPrimary = normalizeModelId(env.NSAT_LOCAL_PRIMARY_MODEL);
  const explicitFallback = normalizeModelId(env.NSAT_LOCAL_FALLBACK_MODEL);

  const primaryCandidates = [
    explicitPrimary,
    ...DEFAULT_PRIMARY_MODELS,
    normalizeModelId(input.configuredPrimaryModel),
    normalizeModelId(input.strategy.inferenceModel),
  ].filter((model): model is string => Boolean(model));

  const fallbackCandidates = [
    explicitFallback,
    ...DEFAULT_FALLBACK_MODELS,
    normalizeModelId(input.strategy.lowComputeModel),
    normalizeModelId(input.strategy.criticalModel),
    ...primaryCandidates,
  ].filter((model): model is string => Boolean(model));

  const primaryModel = firstInstalled(primaryCandidates, installed);
  const fallbackModel = firstInstalled(fallbackCandidates, installed);

  if (!primaryModel || !fallbackModel) {
    throw new Error(
      "Local model policy cannot select a discovered Ollama model; refusing to invent a model ID",
    );
  }

  const reason = explicitPrimary && primaryModel === explicitPrimary
    ? "explicit NSAT_LOCAL_PRIMARY_MODEL"
    : primaryModel === "qwen2.5:7b"
      ? "preferred installed qwen2.5:7b for higher-quality local planning/coding"
      : "installed local fallback";

  return {
    primaryModel,
    lowComputeModel: fallbackModel,
    criticalModel: fallbackModel,
    changed:
      input.configuredPrimaryModel !== primaryModel ||
      input.strategy.inferenceModel !== primaryModel ||
      input.strategy.lowComputeModel !== fallbackModel ||
      input.strategy.criticalModel !== fallbackModel,
    reason,
  };
}

function firstInstalled(
  candidates: readonly string[],
  installed: ReadonlySet<string>,
): string | undefined {
  return candidates.find((candidate) => installed.has(candidate));
}

function normalizeModelId(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
