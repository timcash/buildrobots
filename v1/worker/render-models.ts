export type AgentKey = "antigravity" | "claude" | "codex" | "grok-build";

export interface AgentModelOption {
  value: string;
  label: string;
  series: string;
}

export interface AgentModeOption {
  value: string;
  label: string;
}

export interface AgentSpec {
  id: AgentKey;
  label: string;
  models: AgentModelOption[];
  modes: AgentModeOption[];
}

// Curated from live Legion / Antigravity catalogs.
// Strictly one newest model per series — superseded versions are excluded and rejected by the Worker.
export const RENDER_AGENTS: AgentSpec[] = [
  {
    id: "antigravity",
    label: "Antigravity (agy)",
    models: [
      { value: "gemini-4-neon-high", label: "Gemini 4 Neon", series: "gemini-4-neon" },
      { value: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen", series: "gemini-4-hydrogen" },
      { value: "gemini-4-carbon-high", label: "Gemini 4 Carbon", series: "gemini-4-carbon" },
      { value: "gemini-4-argon-high", label: "Gemini 4 Argon", series: "gemini-4-argon" },
      { value: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash", series: "gemini-flash" },
      { value: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", series: "gemini-orchestrator" },
      { value: "claude-opus-5-5-high", label: "Claude Opus 5.5", series: "claude-opus" },
      { value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5", series: "claude-sonnet" },
      { value: "gpt-oss-120b-medium", label: "GPT-OSS 120B", series: "gpt-oss" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "auto", label: "auto" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "claude",
    label: "Claude",
    models: [
      { value: "opus", label: "Claude Opus 5.5 (latest)", series: "claude-opus" },
      { value: "sonnet", label: "Claude Sonnet 5.5 (latest)", series: "claude-sonnet" },
      { value: "haiku", label: "Claude Haiku 5.5 (latest)", series: "claude-haiku" },
      { value: "fable", label: "Claude Fable 5.2 (latest)", series: "claude-fable" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "codex",
    label: "Codex",
    models: [
      { value: "gpt-6.2-sol", label: "GPT-6.2-Sol", series: "gpt-sol" },
      { value: "gpt-6.2-astra", label: "GPT-6.2-Astra", series: "gpt-astra" },
      { value: "gpt-6.1-terra", label: "GPT-6.1-Terra", series: "gpt-terra" },
      { value: "gpt-6-luna", label: "GPT-6-Luna", series: "gpt-luna" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "grok-build",
    label: "Grok Build",
    models: [
      { value: "grok-4.7", label: "Grok 4.7", series: "grok" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
];

export function normalizeRenderAgent(raw: string): AgentKey | null {
  switch (raw.trim().toLowerCase()) {
    case "":
    case "antigravity":
    case "agy":
      return "antigravity";
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "grok-build":
    case "grok":
      return "grok-build";
    default:
      return null;
  }
}

export function validateRenderAgentModel(
  rawAgent: string,
  rawModel: string,
): { ok: true; agent: AgentKey; model: string } | { ok: false; error: string } {
  const agent = normalizeRenderAgent(rawAgent);
  if (!agent) {
    return {
      ok: false,
      error: `Unsupported agent "${rawAgent}". Supported: antigravity, claude, codex, grok-build.`,
    };
  }
  const spec = RENDER_AGENTS.find((a) => a.id === agent)!;
  let model = rawModel.trim();
  if (!model) {
    return { ok: true, agent, model: spec.models[0].value };
  }
  if (agent === "antigravity" && model.toLowerCase() === "neon") {
    model = "gemini-4-neon-high";
  }
  const allowed = spec.models.find((m) => m.value === model);
  if (!allowed) {
    const names = spec.models.map((m) => m.value).join(", ");
    return {
      ok: false,
      error: `Model "${rawModel}" is not allowed for ${agent}. Only the newest model of each series is allowed: ${names}.`,
    };
  }
  return { ok: true, agent, model: allowed.value };
}
