import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { resolveMcpEndpoint, type AgentConfig, type McpTarget } from "./config";
import type { ExchangeRatesSnapshot } from "./state";

export const RATES_RESOURCE_URI = "harpy://rates/latest";

export interface McpSession {
  target: McpTarget;
  endpoint: string;
  tools: StructuredToolInterface[];
  readRates: () => Promise<ExchangeRatesSnapshot | null>;
  close: () => Promise<void>;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function parseRatesPayload(rawText: string, sourceUri = RATES_RESOURCE_URI): ExchangeRatesSnapshot | null {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const ratesObj =
      parsed.rates && typeof parsed.rates === "object"
        ? (parsed.rates as Record<string, unknown>)
        : parsed;

    const bcvUsd = asFiniteNumber(ratesObj.bcvUsd ?? ratesObj.bcv ?? ratesObj.bcv_usd);
    const parallelUsd = asFiniteNumber(
      ratesObj.parallelUsd ?? ratesObj.parallel ?? ratesObj.parallel_usd
    );
    const capturedAt = asNonEmptyString(
      ratesObj.capturedAt ?? ratesObj.updatedAt ?? parsed.capturedAt ?? parsed.updatedAt
    );

    if (bcvUsd === null && parallelUsd === null) {
      return null;
    }

    return {
      bcvUsd,
      parallelUsd,
      capturedAt,
      sourceUri,
    };
  } catch {
    return null;
  }
}

export async function openMcpSession(
  target: McpTarget,
  config: AgentConfig
): Promise<McpSession> {
  const endpoint = resolveMcpEndpoint(target, config);
  const client = new MultiServerMCPClient({
    prefixToolNameWithServerName: false,
    servers: {
      [target]: {
        transport: "http",
        url: endpoint,
      },
    },
  });

  try {
    const tools = await client.listTools(target);

    const readRates = async (): Promise<ExchangeRatesSnapshot | null> => {
      try {
        const contents = await client.readResource(target, RATES_RESOURCE_URI);
        for (const item of contents) {
          if ("text" in item && typeof item.text === "string" && item.text.trim().length > 0) {
            const parsed = parseRatesPayload(item.text, item.uri || RATES_RESOURCE_URI);
            if (parsed) return parsed;
          }
        }
        return null;
      } catch {
        // Non-fatal: the agent can still answer price queries if the rates resource is temporarily unavailable.
        return null;
      }
    };

    const close = async (): Promise<void> => {
      await client.close();
    };

    return {
      target,
      endpoint,
      tools,
      readRates,
      close,
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
}
