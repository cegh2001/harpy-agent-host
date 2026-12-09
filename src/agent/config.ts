export type McpTarget = "go" | "ts";

export interface AgentConfig {
  geminiApiKey: string;
  geminiModel: string;
  mcpGoUrl: string;
  mcpTsUrl: string;
  defaultMcpTarget: McpTarget;
  recursionLimit: number;
}

const DEFAULT_MCP_GO_URL = "http://127.0.0.1:3003/mcp";
const DEFAULT_MCP_TS_URL = "http://127.0.0.1:3002/mcp";
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const DEFAULT_RECURSION_LIMIT = 8;

function clampRecursionLimit(raw: string | undefined): number {
  if (!raw) return DEFAULT_RECURSION_LIMIT;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_RECURSION_LIMIT;
  return Math.max(2, Math.min(20, parsed));
}

export function getAgentConfig(): AgentConfig {
  const rawDefaultTarget = process.env.DEFAULT_MCP_TARGET?.trim().toLowerCase();
  const defaultMcpTarget: McpTarget = rawDefaultTarget === "ts" ? "ts" : "go";

  return {
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || "",
    geminiModel: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    mcpGoUrl: process.env.MCP_GO_URL?.trim() || DEFAULT_MCP_GO_URL,
    mcpTsUrl: process.env.MCP_TS_URL?.trim() || DEFAULT_MCP_TS_URL,
    defaultMcpTarget,
    recursionLimit: clampRecursionLimit(process.env.LANGGRAPH_RECURSION_LIMIT),
  };
}

export function resolveMcpEndpoint(target: McpTarget, config: AgentConfig): string {
  return target === "ts" ? config.mcpTsUrl : config.mcpGoUrl;
}
