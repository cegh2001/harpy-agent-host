import { Annotation, MessagesAnnotation } from "@langchain/langgraph";
import type { McpTarget } from "./config";

export type RegionSelection = "all" | "la-guaira" | "caracas";

export interface ExchangeRatesSnapshot {
  bcvUsd: number | null;
  parallelUsd: number | null;
  capturedAt: string | null;
  sourceUri: string;
}

export interface ToolErrorSnapshot {
  toolName: string;
  message: string;
}

export interface AgentSharedState {
  mcpTarget: McpTarget;
  mcpEndpoint: string;
  region: RegionSelection;
  recursionLimit: number;
  activeStep: string | null;
  stepCount: number;
  rates: ExchangeRatesSnapshot | null;
  lastShoppingPlan: Record<string, unknown> | null;
  lastToolError: ToolErrorSnapshot | null;
}

export const HarpyGraphAnnotation = Annotation.Root({
  ...MessagesAnnotation.spec,
  mcpTarget: Annotation<McpTarget>({
    reducer: (_prev, next) => next,
    default: () => "go" as McpTarget,
  }),
  mcpEndpoint: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  region: Annotation<RegionSelection>({
    reducer: (_prev, next) => next,
    default: () => "all" as RegionSelection,
  }),
  rates: Annotation<ExchangeRatesSnapshot | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  lastShoppingPlan: Annotation<Record<string, unknown> | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  lastToolError: Annotation<ToolErrorSnapshot | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
});

export type HarpyGraphState = typeof HarpyGraphAnnotation.State;

export interface SharedStateRuntimeMeta {
  mcpTarget: McpTarget;
  mcpEndpoint: string;
  region: RegionSelection;
  recursionLimit: number;
  activeStep: string | null;
  stepCount: number;
}

export function extractSharedState(
  state: Partial<HarpyGraphState>,
  meta: SharedStateRuntimeMeta
): AgentSharedState {
  return {
    mcpTarget: state.mcpTarget ?? meta.mcpTarget,
    mcpEndpoint: state.mcpEndpoint || meta.mcpEndpoint,
    region: state.region ?? meta.region,
    recursionLimit: meta.recursionLimit,
    activeStep: meta.activeStep,
    stepCount: meta.stepCount,
    rates: state.rates ?? null,
    lastShoppingPlan: state.lastShoppingPlan ?? null,
    lastToolError: state.lastToolError ?? null,
  };
}
