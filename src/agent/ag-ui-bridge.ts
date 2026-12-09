import { randomUUID } from "node:crypto";
import { EventType, type BaseEvent } from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";
import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { z } from "zod";
import type { McpTarget } from "./config";
import { computeNewTurnMessages, type IncomingAgUiMessage } from "./graph";
import {
  extractSharedState,
  type ExchangeRatesSnapshot,
  type HarpyGraphState,
  type RegionSelection,
} from "./state";

const GRAPH_NODE_NAMES = new Set(["load_context", "agent", "tools"]);

const IncomingMessageSchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    content: z.unknown().optional(),
    toolCallId: z.string().optional(),
  })
  .passthrough();

export const RunAgentRequestSchema = z
  .object({
    threadId: z.string().min(1),
    runId: z.string().min(1),
    state: z.record(z.string(), z.unknown()).optional(),
    messages: z.array(IncomingMessageSchema).min(1),
    tools: z.array(z.unknown()).optional(),
    context: z.array(z.unknown()).optional(),
    forwardedProps: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export type ValidatedRunAgentInput = z.infer<typeof RunAgentRequestSchema>;

export interface CompiledHarpyGraphLike {
  getState: (config: {
    configurable: { thread_id: string };
  }) => Promise<{ values?: Partial<HarpyGraphState> }>;
  streamEvents: (
    input: Partial<HarpyGraphState>,
    options: {
      version: "v2";
      recursionLimit: number;
      configurable: { thread_id: string };
      signal?: AbortSignal;
    }
  ) => AsyncIterable<LangGraphStreamEvent>;
}

export interface LangGraphStreamEvent {
  event: string;
  name: string;
  run_id?: string;
  metadata?: Record<string, unknown>;
  data?: {
    chunk?: unknown;
    input?: unknown;
    output?: unknown;
    error?: unknown;
  };
}

export interface BridgeExecutionContext {
  graph: CompiledHarpyGraphLike;
  input: ValidatedRunAgentInput;
  mcpTarget: McpTarget;
  mcpEndpoint: string;
  region: RegionSelection;
  recursionLimit: number;
  acceptHeader?: string;
  signal?: AbortSignal;
}

export function resolveRunOptions(
  input: ValidatedRunAgentInput,
  defaultTarget: McpTarget
): { mcpTarget: McpTarget; region: RegionSelection } {
  const rawTarget =
    input.forwardedProps?.mcpTarget ?? input.state?.mcpTarget ?? defaultTarget;
  const mcpTarget: McpTarget = rawTarget === "ts" ? "ts" : "go";

  const rawRegion = input.forwardedProps?.region ?? input.state?.region;
  const region: RegionSelection =
    rawRegion === "la-guaira" || rawRegion === "caracas" ? rawRegion : "all";

  return { mcpTarget, region };
}

function extractTextDelta(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") return "";
  const content = (chunk as { content?: unknown }).content;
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
  return "";
}

function extractToolCallMetaFromInput(rawInput: unknown): {
  toolCallId?: string;
  argsText: string;
} {
  if (rawInput === undefined || rawInput === null) {
    return { argsText: "{}" };
  }

  let candidate: unknown = rawInput;
  if (
    candidate !== null &&
    typeof candidate === "object" &&
    !Array.isArray(candidate) &&
    "input" in candidate &&
    Object.keys(candidate as Record<string, unknown>).length === 1
  ) {
    candidate = (candidate as { input: unknown }).input;
  }

  if (typeof candidate === "string") {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (
        parsed &&
        typeof parsed === "object" &&
        "type" in parsed &&
        (parsed as { type?: unknown }).type === "tool_call"
      ) {
        const tc = parsed as { id?: unknown; args?: unknown };
        return {
          toolCallId: typeof tc.id === "string" && tc.id ? tc.id : undefined,
          argsText: JSON.stringify(tc.args ?? {}),
        };
      }
      return { argsText: candidate };
    } catch {
      return { argsText: candidate };
    }
  }

  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "type" in candidate &&
    (candidate as { type?: unknown }).type === "tool_call"
  ) {
    const tc = candidate as { id?: unknown; args?: unknown };
    return {
      toolCallId: typeof tc.id === "string" && tc.id ? tc.id : undefined,
      argsText: JSON.stringify(tc.args ?? {}),
    };
  }

  return { argsText: JSON.stringify(candidate) };
}

function serializeToolOutput(rawOutput: unknown): string {
  if (rawOutput instanceof ToolMessage) {
    return typeof rawOutput.content === "string"
      ? rawOutput.content
      : JSON.stringify(rawOutput.content);
  }
  if (typeof rawOutput === "string") {
    return rawOutput;
  }
  if (rawOutput && typeof rawOutput === "object" && "content" in rawOutput) {
    const content = (rawOutput as { content: unknown }).content;
    return typeof content === "string" ? content : JSON.stringify(content);
  }
  return JSON.stringify(rawOutput ?? "");
}

function hasToolOutputError(rawOutput: unknown, contentText: string): boolean {
  if (rawOutput instanceof ToolMessage && rawOutput.status === "error") {
    return true;
  }
  if (
    rawOutput &&
    typeof rawOutput === "object" &&
    "status" in rawOutput &&
    (rawOutput as { status?: unknown }).status === "error"
  ) {
    return true;
  }

  try {
    const parsed = JSON.parse(contentText) as {
      isError?: unknown;
      error?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return false;
    if (parsed.isError === true) return true;
    const errorCode =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error && typeof parsed.error === "object" && "code" in parsed.error
          ? (parsed.error as { code?: unknown }).code
          : undefined;
    return (
      errorCode === "PRODUCT_SLUG_NOT_FOUND" ||
      errorCode === "NO_MATCHING_PRODUCTS"
    );
  } catch {
    return false;
  }
}

function isGraphRecursionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "GraphRecursionError" ||
    error.message.toLowerCase().includes("recursion limit")
  );
}

function isGraphNodeEvent(event: LangGraphStreamEvent): boolean {
  if (!GRAPH_NODE_NAMES.has(event.name)) {
    return false;
  }
  const nodeMeta = event.metadata?.langgraph_node;
  return nodeMeta === undefined || nodeMeta === event.name;
}

function tryUpdateStateFromNodeOutput(
  nodeName: string,
  output: unknown,
  current: Partial<HarpyGraphState>
): Partial<HarpyGraphState> {
  if (!output || typeof output !== "object") {
    return current;
  }
  const patch = output as Partial<HarpyGraphState>;
  const next = { ...current };

  if (nodeName === "load_context" && patch.rates !== undefined) {
    next.rates = patch.rates as ExchangeRatesSnapshot | null;
  }
  if (nodeName === "tools") {
    if (patch.lastShoppingPlan !== undefined) {
      next.lastShoppingPlan = patch.lastShoppingPlan;
    }
    if (patch.lastToolError !== undefined) {
      next.lastToolError = patch.lastToolError;
    }
  }

  return next;
}

/**
 * Generates typed AG-UI protocol events from a LangGraph streamEvents v2 run.
 */
export async function* streamLangGraphAsAgUiEvents(
  ctx: BridgeExecutionContext
): AsyncGenerator<BaseEvent> {
  const {
    graph,
    input,
    mcpTarget,
    mcpEndpoint,
    region,
    recursionLimit,
    signal,
  } = ctx;

  const threadConfig = { configurable: { thread_id: input.threadId } };
  const snapshot = await graph.getState(threadConfig).catch(() => ({
    values: undefined,
  }));
  const existingState = snapshot.values ?? {};
  const existingMessages: BaseMessage[] = Array.isArray(existingState.messages)
    ? existingState.messages
    : [];

  const turnMessages = computeNewTurnMessages(
    existingMessages,
    input.messages as IncomingAgUiMessage[]
  );

  let shadowState: Partial<HarpyGraphState> = {
    mcpTarget,
    mcpEndpoint,
    region,
    rates: existingState.rates ?? null,
    lastShoppingPlan: existingState.lastShoppingPlan ?? null,
    lastToolError: null,
  };

  let stepCount = 0;
  let activeStep: string | null = null;
  let activeMessageId: string | null = null;
  const pendingToolCallIdsByName = new Map<string, string[]>();
  const runIdToToolCallId = new Map<string, string>();
  const activeNodeRunIds = new Set<string>();

  const buildSnapshotEvent = (): BaseEvent => ({
    type: EventType.STATE_SNAPSHOT,
    timestamp: Date.now(),
    snapshot: extractSharedState(shadowState, {
      mcpTarget,
      mcpEndpoint,
      region,
      recursionLimit,
      activeStep,
      stepCount,
    }),
  });

  yield {
    type: EventType.RUN_STARTED,
    timestamp: Date.now(),
    threadId: input.threadId,
    runId: input.runId,
  };

  yield buildSnapshotEvent();

  try {
    const eventStream = graph.streamEvents(
      {
        messages: turnMessages,
        mcpTarget,
        mcpEndpoint,
        region,
        lastToolError: null,
      },
      {
        version: "v2",
        recursionLimit,
        configurable: { thread_id: input.threadId },
        signal,
      }
    );

    for await (const event of eventStream) {
      if (event.event === "on_chain_start" && isGraphNodeEvent(event)) {
        const nodeRunKey = event.run_id || `${event.name}_${stepCount}`;
        if (!activeNodeRunIds.has(nodeRunKey)) {
          activeNodeRunIds.add(nodeRunKey);
          stepCount += 1;
          activeStep = event.name;
          yield {
            type: EventType.STEP_STARTED,
            timestamp: Date.now(),
            stepName: event.name,
          };
          yield buildSnapshotEvent();
        }
        continue;
      }

      if (event.event === "on_chain_end" && isGraphNodeEvent(event)) {
        const nodeRunKey = event.run_id || "";
        if (!nodeRunKey || activeNodeRunIds.has(nodeRunKey)) {
          if (nodeRunKey) activeNodeRunIds.delete(nodeRunKey);
          shadowState = tryUpdateStateFromNodeOutput(
            event.name,
            event.data?.output,
            shadowState
          );
          activeStep = null;
          yield buildSnapshotEvent();
          yield {
            type: EventType.STEP_FINISHED,
            timestamp: Date.now(),
            stepName: event.name,
          };
        }
        continue;
      }

      if (event.event === "on_chat_model_stream") {
        const delta = extractTextDelta(event.data?.chunk);
        if (delta.length === 0) continue;

        if (!activeMessageId) {
          activeMessageId = `msg_${randomUUID()}`;
          yield {
            type: EventType.TEXT_MESSAGE_START,
            timestamp: Date.now(),
            messageId: activeMessageId,
            role: "assistant",
          };
        }

        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          timestamp: Date.now(),
          messageId: activeMessageId,
          delta,
        };
        continue;
      }

      if (event.event === "on_chat_model_end") {
        if (activeMessageId) {
          yield {
            type: EventType.TEXT_MESSAGE_END,
            timestamp: Date.now(),
            messageId: activeMessageId,
          };
          activeMessageId = null;
        }

        const output = event.data?.output as
          | { tool_calls?: Array<{ id?: string; name?: string }> }
          | undefined;
        if (output && Array.isArray(output.tool_calls)) {
          for (const tc of output.tool_calls) {
            if (tc.name && tc.id) {
              const queue = pendingToolCallIdsByName.get(tc.name) ?? [];
              queue.push(tc.id);
              pendingToolCallIdsByName.set(tc.name, queue);
            }
          }
        }
        continue;
      }

      if (event.event === "on_tool_start") {
        const meta = extractToolCallMetaFromInput(event.data?.input);
        const queue = pendingToolCallIdsByName.get(event.name);
        const queuedId = queue && queue.length > 0 ? queue.shift() : undefined;
        const toolCallId =
          meta.toolCallId || queuedId || event.run_id || `call_${randomUUID()}`;
        if (event.run_id) {
          runIdToToolCallId.set(event.run_id, toolCallId);
        }

        yield {
          type: EventType.TOOL_CALL_START,
          timestamp: Date.now(),
          toolCallId,
          toolCallName: event.name,
        };
        yield {
          type: EventType.TOOL_CALL_ARGS,
          timestamp: Date.now(),
          toolCallId,
          delta: meta.argsText,
        };
        yield {
          type: EventType.TOOL_CALL_END,
          timestamp: Date.now(),
          toolCallId,
        };
        continue;
      }

      if (event.event === "on_tool_end") {
        const toolCallId =
          (event.run_id && runIdToToolCallId.get(event.run_id)) ||
          event.run_id ||
          `call_${randomUUID()}`;
        if (event.run_id) {
          runIdToToolCallId.delete(event.run_id);
        }

        const content = serializeToolOutput(event.data?.output);
        const isError = hasToolOutputError(event.data?.output, content);

        yield {
          type: EventType.TOOL_CALL_RESULT,
          timestamp: Date.now(),
          messageId: `tool_msg_${randomUUID()}`,
          toolCallId,
          role: "tool",
          content,
          ...(isError ? { metadata: { isError: true } } : {}),
        };
        continue;
      }

      if (event.event === "on_tool_error") {
        const toolCallId =
          (event.run_id && runIdToToolCallId.get(event.run_id)) ||
          event.run_id ||
          `call_${randomUUID()}`;
        if (event.run_id) {
          runIdToToolCallId.delete(event.run_id);
        }
        const errText =
          event.data?.error instanceof Error
            ? event.data.error.message
            : String(event.data?.error ?? "Tool execution failed");

        yield {
          type: EventType.TOOL_CALL_RESULT,
          timestamp: Date.now(),
          messageId: `tool_msg_${randomUUID()}`,
          toolCallId,
          role: "tool",
          metadata: { isError: true },
          content: JSON.stringify({
            isError: true,
            toolName: event.name,
            message: errText,
          }),
        };
      }
    }

    if (activeMessageId) {
      yield {
        type: EventType.TEXT_MESSAGE_END,
        timestamp: Date.now(),
        messageId: activeMessageId,
      };
      activeMessageId = null;
    }

    yield buildSnapshotEvent();
    yield {
      type: EventType.RUN_FINISHED,
      timestamp: Date.now(),
      threadId: input.threadId,
      runId: input.runId,
    };
  } catch (error) {
    if (activeMessageId) {
      yield {
        type: EventType.TEXT_MESSAGE_END,
        timestamp: Date.now(),
        messageId: activeMessageId,
      };
    }

    const code = isGraphRecursionError(error)
      ? "RECURSION_LIMIT_REACHED"
      : "AGENT_RUN_ERROR";
    const message =
      code === "RECURSION_LIMIT_REACHED"
        ? `LangGraph stopped after reaching recursionLimit=${recursionLimit} without converging.`
        : error instanceof Error
          ? error.message
          : "Unexpected error during agent run.";

    yield {
      type: EventType.RUN_ERROR,
      timestamp: Date.now(),
      code,
      message,
    };
  }
}

export function createAgUiSseResponse(
  ctx: BridgeExecutionContext,
  onFinally?: () => Promise<void> | void
): Response {
  const encoder = new EventEncoder({
    accept: ctx.acceptHeader || "text/event-stream",
  });
  const textEncoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamLangGraphAsAgUiEvents(ctx)) {
          const frame = encoder.encode(event);
          controller.enqueue(textEncoder.encode(frame));
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to encode AG-UI stream.";
        const fallbackError: BaseEvent = {
          type: EventType.RUN_ERROR,
          timestamp: Date.now(),
          code: "STREAM_BRIDGE_ERROR",
          message,
        };
        controller.enqueue(textEncoder.encode(encoder.encode(fallbackError)));
      } finally {
        await Promise.resolve(onFinally?.()).catch(() => undefined);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": encoder.getContentType(),
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
