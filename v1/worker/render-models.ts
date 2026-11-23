export type AgentKey = "antigravity" | "claude" | "codex" | "grok-build";
export type RenderEffort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export interface RenderModelOption {
  id: string;
  label: string;
  series: string;
  provider: AgentKey;
  efforts: RenderEffort[];
  defaultEffort: RenderEffort;
  effortSuffixModel?: boolean;
  cliModel?: string;
}

export const EFFORT_LABELS: Record<RenderEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
};

// Unified newest-model-per-series catalog.
// The UI only shows Model + Effort; the backend automatically routes each model to its timcash/agent provider
// with full-access enabled by default. Superseded versions of any series are excluded and rejected.
export const RENDER_MODELS: RenderModelOption[] = [
  {
    id: "opus",
    label: "Claude Opus 5.5",
    series: "claude-opus",
    provider: "claude",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "sonnet",
    label: "Claude Sonnet 5.5",
    series: "claude-sonnet",
    provider: "claude",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "haiku",
    label: "Claude Haiku 5.5",
    series: "claude-haiku",
    provider: "claude",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "fable",
    label: "Claude Fable 5.2",
    series: "claude-fable",
    provider: "claude",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "gpt-6.2-sol",
    label: "GPT-6.2-Sol",
    series: "gpt-sol",
    provider: "codex",
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultEffort: "high",
  },
  {
    id: "gpt-6.2-astra",
    label: "GPT-6.2-Astra",
    series: "gpt-astra",
    provider: "codex",
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultEffort: "high",
  },
  {
    id: "gpt-6.1-terra",
    label: "GPT-6.1-Terra",
    series: "gpt-terra",
    provider: "codex",
    efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultEffort: "high",
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6-Luna",
    series: "gpt-luna",
    provider: "codex",
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
  },
  {
    id: "grok-4.7",
    label: "Grok 4.7",
    series: "grok",
    provider: "grok-build",
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    series: "gemini-4-neon",
    provider: "antigravity",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    effortSuffixModel: true,
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    series: "gemini-4-hydrogen",
    provider: "antigravity",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    effortSuffixModel: true,
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    series: "gemini-4-carbon",
    provider: "antigravity",
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
    effortSuffixModel: true,
  },
  {
    id: "gemini-4-argon",
    label: "Gemini 4 Argon",
    series: "gemini-4-argon",
    provider: "antigravity",
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
    effortSuffixModel: true,
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    series: "gemini-flash",
    provider: "antigravity",
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
    effortSuffixModel: true,
  },
  {
    id: "gemini-pro-orchestrator-neon",
    label: "Orchestrator (Neon)",
    series: "gemini-orchestrator",
    provider: "antigravity",
    efforts: ["high"],
    defaultEffort: "high",
  },
  {
    id: "gpt-oss-120b",
    label: "GPT-OSS 120B",
    series: "gpt-oss",
    provider: "antigravity",
    efforts: ["medium"],
    defaultEffort: "medium",
    cliModel: "gpt-oss-120b-medium",
  },
];

export interface ResolvedRenderRoute {
  ok: true;
  agent: AgentKey;
  modelId: string;
  providerModel: string;
  effort: RenderEffort;
  mode: "full-access";
}

export function getRenderModelOption(id: string): RenderModelOption {
  return RENDER_MODELS.find((m) => m.id === id) ?? RENDER_MODELS[0];
}

export function resolveRenderModelRoute(
  rawModel: string,
  rawEffort = "",
): ResolvedRenderRoute | { ok: false; error: string } {
  let normalizedModel = rawModel.trim().toLowerCase();
  let impliedEffort = "";

  if (!normalizedModel) {
    normalizedModel = RENDER_MODELS[0].id;
  } else if (normalizedModel === "neon") {
    normalizedModel = "gemini-4-neon";
  } else if (normalizedModel === "gpt-oss-120b-medium") {
    normalizedModel = "gpt-oss-120b";
  } else {
    const suffixMatch = /^(gemini-4-neon|gemini-4-hydrogen|gemini-4-carbon|gemini-4-argon|gemini-3\.8-flash)-(low|medium|high|xhigh)$/.exec(
      normalizedModel,
    );
    if (suffixMatch) {
      normalizedModel = suffixMatch[1];
      impliedEffort = suffixMatch[2];
    }
  }

  const spec = RENDER_MODELS.find((m) => m.id === normalizedModel);
  if (!spec) {
    const allowed = RENDER_MODELS.map((m) => m.id).join(", ");
    return {
      ok: false,
      error: `Model "${rawModel}" is not allowed. Only the newest model of each series is allowed: ${allowed}.`,
    };
  }

  const chosenEffortRaw = (rawEffort.trim().toLowerCase() || impliedEffort || spec.defaultEffort) as RenderEffort;
  if (!spec.efforts.includes(chosenEffortRaw)) {
    return {
      ok: false,
      error: `Effort "${rawEffort}" is not supported for ${spec.label}. Allowed: ${spec.efforts.join(", ")}.`,
    };
  }

  const providerModel = spec.effortSuffixModel
    ? `${spec.id}-${chosenEffortRaw}`
    : spec.cliModel || spec.id;

  return {
    ok: true,
    agent: spec.provider,
    modelId: spec.id,
    providerModel,
    effort: chosenEffortRaw,
    mode: "full-access",
  };
}
