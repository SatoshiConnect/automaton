import { describe, expect, it } from "vitest";
import { resolveLocalModelPolicy } from "../../inference/local-model-policy.js";
import { DEFAULT_MODEL_STRATEGY_CONFIG } from "../../inference/types.js";

describe("local model policy", () => {
  it("prefers the installed 7B model and keeps the 3B fallback", () => {
    const result = resolveLocalModelPolicy({
      installedModelIds: ["qwen2.5:3b", "qwen2.5:7b"],
      configuredPrimaryModel: "qwen2.5:3b",
      strategy: {
        ...DEFAULT_MODEL_STRATEGY_CONFIG,
        inferenceModel: "qwen2.5:3b",
        lowComputeModel: "qwen2.5:3b",
        criticalModel: "qwen2.5:3b",
      },
      environment: {},
    });

    expect(result.primaryModel).toBe("qwen2.5:7b");
    expect(result.lowComputeModel).toBe("qwen2.5:3b");
    expect(result.criticalModel).toBe("qwen2.5:3b");
    expect(result.changed).toBe(true);
  });

  it("uses the installed fallback when 7B is unavailable", () => {
    const result = resolveLocalModelPolicy({
      installedModelIds: ["qwen2.5:3b"],
      configuredPrimaryModel: "qwen2.5:7b",
      strategy: {
        ...DEFAULT_MODEL_STRATEGY_CONFIG,
        inferenceModel: "qwen2.5:7b",
        lowComputeModel: "qwen2.5:3b",
        criticalModel: "qwen2.5:3b",
      },
      environment: {},
    });

    expect(result.primaryModel).toBe("qwen2.5:3b");
    expect(result.lowComputeModel).toBe("qwen2.5:3b");
    expect(result.reason).toBe("installed local fallback");
  });

  it("honors an explicit installed primary model", () => {
    const result = resolveLocalModelPolicy({
      installedModelIds: ["qwen2.5:3b", "qwen2.5:7b", "custom:latest"],
      configuredPrimaryModel: "qwen2.5:3b",
      strategy: {
        ...DEFAULT_MODEL_STRATEGY_CONFIG,
        inferenceModel: "qwen2.5:3b",
        lowComputeModel: "qwen2.5:3b",
        criticalModel: "qwen2.5:3b",
      },
      environment: { NSAT_LOCAL_PRIMARY_MODEL: "custom:latest" },
    });

    expect(result.primaryModel).toBe("custom:latest");
    expect(result.reason).toBe("explicit NSAT_LOCAL_PRIMARY_MODEL");
  });

  it("rejects an empty discovered model list", () => {
    expect(() => resolveLocalModelPolicy({
      installedModelIds: [],
      configuredPrimaryModel: "qwen2.5:7b",
      strategy: DEFAULT_MODEL_STRATEGY_CONFIG,
      environment: {},
    })).toThrow("refusing to invent a model ID");
  });
});
