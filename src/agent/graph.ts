import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import {
  AIMessage,
  BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type ToolCall,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import type { AgentConfig } from "./config";
import {
  HarpyGraphAnnotation,
  type ExchangeRatesSnapshot,
  type HarpyGraphState,
  type RegionSelection,
  type ToolErrorSnapshot,
} from "./state";

export interface IncomingAgUiMessage {
  id: string;
  role: string;
  content?: unknown;
  toolCallId?: string;
}

export interface ChatModelLike {
  invoke: (
    messages: BaseMessage[],
    config?: RunnableConfig
  ) => Promise<AIMessage>;
  bindTools?: (tools: StructuredToolInterface[]) => ChatModelLike;
}

export interface HarpyGraphDeps {
  model: ChatModelLike;
  tools: StructuredToolInterface[];
  readRates: () => Promise<ExchangeRatesSnapshot | null>;
  checkpointer?: MemorySaver;
}

const globalCheckpointerStore = globalThis as unknown as {
  __harpyAgentCheckpointer?: MemorySaver;
};

export function getSharedCheckpointer(): MemorySaver {
  if (!globalCheckpointerStore.__harpyAgentCheckpointer) {
    globalCheckpointerStore.__harpyAgentCheckpointer = new MemorySaver();
  }
  return globalCheckpointerStore.__harpyAgentCheckpointer;
}

export function createGeminiModel(config: AgentConfig): ChatGoogleGenerativeAI {
  if (!config.geminiApiKey) {
    throw new Error(
      "Missing GEMINI_API_KEY in environment variables for harpy-agent-host."
    );
  }

  return new ChatGoogleGenerativeAI({
    model: config.geminiModel,
    apiKey: config.geminiApiKey,
    temperature: 0.1,
    streaming: true,
  });
}

function buildSystemPrompt(
  region: RegionSelection,
  rates: ExchangeRatesSnapshot | null
): string {
  const regionLine =
    region === "all"
      ? "Región activa por defecto: todas las regiones disponibles (la-guaira y caracas)."
      : `Región activa seleccionada por el usuario: '${region}'. Úsala cuando consultes herramientas de precios salvo que el usuario pida otra región.`;

  const ratesLine = rates
    ? `Tasas de referencia cargadas desde harpy://rates/latest -> BCV USD: ${rates.bcvUsd ?? "N/D"} Bs, Paralelo USD: ${rates.parallelUsd ?? "N/D"} Bs.`
    : "Tasas de referencia aún no disponibles desde harpy://rates/latest.";

  return [
    "Eres el asistente de compras de Harpy Radar.",
    "Responde en español profesional y neutro, de forma clara, concisa y accionable.",
    regionLine,
    ratesLine,
    "Reglas de herramientas:",
    "- Para preguntas de 'dónde comprar más barato X' o listas de compras, llama directamente a `find_best_places_to_buy` con los nombres o slugs.",
    "- Usa `search_products` solo para exploración de catálogo, `compare_product_prices` para comparar tiendas de un SKU específico y `get_market_overview` para resumen/anomalías del mercado.",
    "- Si una herramienta responde con `isError: true` o `PRODUCT_SLUG_NOT_FOUND` / `NO_MATCHING_PRODUCTS`, lee las sugerencias devueltas y corrige tu llamada en el siguiente paso.",
  ].join("\n");
}

function messageContentToText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          const text = (part as { text?: unknown }).text;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .join("");
  }
  if (content === null || content === undefined) {
    return "";
  }
  return JSON.stringify(content);
}

/**
 * Extracts only the unseen user/tool messages for this turn so MemorySaver
 * retains canonical AIMessage + ToolMessage history without duplication.
 */
export function computeNewTurnMessages(
  existingMessages: BaseMessage[],
  incomingMessages: IncomingAgUiMessage[]
): BaseMessage[] {
  const existingIds = new Set(
    existingMessages
      .map((msg) => msg.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );

  const existingUserCount = existingMessages.filter(
    (msg) => msg._getType() === "human"
  ).length;

  let seenIncomingUsers = 0;
  const result: BaseMessage[] = [];

  for (const msg of incomingMessages) {
    const text = messageContentToText(msg.content);

    if (msg.role === "user") {
      seenIncomingUsers += 1;
      const alreadyStored =
        (msg.id && existingIds.has(msg.id)) ||
        seenIncomingUsers <= existingUserCount;
      if (!alreadyStored) {
        result.push(new HumanMessage({ id: msg.id, content: text }));
      }
      continue;
    }

    if (
      msg.role === "tool" &&
      msg.toolCallId &&
      !(msg.id && existingIds.has(msg.id)) &&
      seenIncomingUsers > existingUserCount
    ) {
      result.push(
        new ToolMessage({
          id: msg.id,
          tool_call_id: msg.toolCallId,
          content: text,
        })
      );
    }
  }

  return result;
}

function extractShoppingPlanFromResult(
  toolName: string,
  contentText: string,
  isErrorResult: boolean
): Record<string, unknown> | undefined {
  if (isErrorResult || toolName !== "find_best_places_to_buy") {
    return undefined;
  }

  try {
    const parsed = JSON.parse(contentText) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      !("isError" in parsed && (parsed as { isError?: unknown }).isError === true)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function detectToolError(
  toolName: string,
  contentText: string,
  status?: string
): ToolErrorSnapshot | null {
  if (status === "error") {
    return { toolName, message: contentText };
  }

  try {
    const parsed = JSON.parse(contentText) as {
      isError?: unknown;
      error?: { message?: unknown; code?: unknown };
      message?: unknown;
    };
    if (parsed && parsed.isError === true) {
      const msg =
        typeof parsed.error?.message === "string"
          ? parsed.error.message
          : typeof parsed.message === "string"
            ? parsed.message
            : contentText;
      return { toolName, message: msg };
    }
  } catch {
    // Plain text non-JSON response is valid when status !== "error".
  }

  return null;
}

export function buildHarpyGraph({
  model,
  tools,
  readRates,
  checkpointer = getSharedCheckpointer(),
}: HarpyGraphDeps) {
  const boundModel =
    tools.length > 0 && typeof model.bindTools === "function"
      ? model.bindTools(tools)
      : model;

  const toolMap = new Map<string, StructuredToolInterface>(
    tools.map((tool) => [tool.name, tool])
  );

  const loadContextNode = async (
    state: HarpyGraphState
  ): Promise<Partial<HarpyGraphState>> => {
    const rates = await readRates();
    return {
      rates: rates ?? state.rates ?? null,
    };
  };

  const agentNode = async (
    state: HarpyGraphState,
    config: RunnableConfig
  ): Promise<Partial<HarpyGraphState>> => {
    const systemPrompt = buildSystemPrompt(state.region, state.rates);
    const response = await boundModel.invoke(
      [new SystemMessage(systemPrompt), ...state.messages],
      config
    );
    return {
      messages: [response],
    };
  };

  const toolsNode = async (
    state: HarpyGraphState,
    config: RunnableConfig
  ): Promise<Partial<HarpyGraphState>> => {
    const lastMessage = state.messages.at(-1);
    if (!(lastMessage instanceof AIMessage) || !lastMessage.tool_calls?.length) {
      return {};
    }

    const toolMessages: ToolMessage[] = [];
    let nextShoppingPlan = state.lastShoppingPlan;
    let nextToolError: ToolErrorSnapshot | null = null;

    for (let index = 0; index < lastMessage.tool_calls.length; index += 1) {
      const tc: ToolCall = lastMessage.tool_calls[index];
      const toolCallId = tc.id || `call_${Date.now()}_${index}`;
      const tool = toolMap.get(tc.name);

      if (!tool) {
        const missingPayload = JSON.stringify({
          isError: true,
          error: {
            code: "TOOL_NOT_FOUND",
            message: `Tool '${tc.name}' is not available on the active MCP server.`,
          },
        });
        nextToolError = {
          toolName: tc.name,
          message: `Tool '${tc.name}' is not available on the active MCP server.`,
        };
        toolMessages.push(
          new ToolMessage({
            tool_call_id: toolCallId,
            name: tc.name,
            status: "error",
            content: missingPayload,
          })
        );
        continue;
      }

      try {
        const rawOutput = await tool.invoke(
          {
            type: "tool_call" as const,
            id: toolCallId,
            name: tc.name,
            args: tc.args ?? {},
          },
          config
        );

        if (rawOutput instanceof ToolMessage) {
          const text = messageContentToText(rawOutput.content);
          const err = detectToolError(tc.name, text, rawOutput.status);
          if (err) {
            nextToolError = err;
          }
          const plan = extractShoppingPlanFromResult(tc.name, text, Boolean(err));
          if (plan) {
            nextShoppingPlan = plan;
          }
          toolMessages.push(
            new ToolMessage({
              tool_call_id: rawOutput.tool_call_id || toolCallId,
              name: rawOutput.name || tc.name,
              status: err ? "error" : rawOutput.status,
              content: text,
              artifact: rawOutput.artifact,
            })
          );
        } else {
          const text = messageContentToText(rawOutput);
          const err = detectToolError(tc.name, text);
          if (err) {
            nextToolError = err;
          }
          const plan = extractShoppingPlanFromResult(tc.name, text, Boolean(err));
          if (plan) {
            nextShoppingPlan = plan;
          }
          toolMessages.push(
            new ToolMessage({
              tool_call_id: toolCallId,
              name: tc.name,
              status: err ? "error" : "success",
              content: text,
            })
          );
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        const errorPayload = JSON.stringify({
          isError: true,
          toolName: tc.name,
          message,
        });
        nextToolError = { toolName: tc.name, message };
        toolMessages.push(
          new ToolMessage({
            tool_call_id: toolCallId,
            name: tc.name,
            status: "error",
            content: errorPayload,
          })
        );
      }
    }

    return {
      messages: toolMessages,
      lastShoppingPlan: nextShoppingPlan,
      lastToolError: nextToolError,
    };
  };

  const routeAfterAgent = (state: HarpyGraphState): "tools" | typeof END => {
    const lastMessage = state.messages.at(-1);
    if (lastMessage instanceof AIMessage && lastMessage.tool_calls?.length) {
      return "tools";
    }
    return END;
  };

  const workflow = new StateGraph(HarpyGraphAnnotation)
    .addNode("load_context", loadContextNode)
    .addNode("agent", agentNode)
    .addNode("tools", toolsNode)
    .addEdge(START, "load_context")
    .addEdge("load_context", "agent")
    .addConditionalEdges("agent", routeAfterAgent, {
      tools: "tools",
      [END]: END,
    })
    .addEdge("tools", "agent");

  return workflow.compile({ checkpointer });
}
