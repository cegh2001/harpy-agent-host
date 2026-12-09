import { EventType, type BaseEvent } from "@ag-ui/core";
import { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, AIMessageChunk, BaseMessage } from "@langchain/core/messages";
import { ChatGenerationChunk, type ChatResult } from "@langchain/core/outputs";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { MemorySaver } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createAgUiSseResponse,
  streamLangGraphAsAgUiEvents,
} from "../src/agent/ag-ui-bridge";
import { buildHarpyGraph, type ChatModelLike } from "../src/agent/graph";
import type { AgentSharedState, ExchangeRatesSnapshot } from "../src/agent/state";

class FakeStreamingChatModel extends BaseChatModel implements ChatModelLike {
  private callIndex = 0;

  constructor(
    private readonly handler: (
      messages: BaseMessage[],
      callIndex: number
    ) => AIMessage
  ) {
    super({});
  }

  _llmType(): string {
    return "fake-streaming-chat-model";
  }

  override bindTools(): this {
    return this;
  }

  async _generate(
    messages: BaseMessage[],
    _options: this["ParsedCallOptions"],
    runManager?: CallbackManagerForLLMRun
  ): Promise<ChatResult> {
    const currentCall = this.callIndex;
    this.callIndex += 1;
    const message = this.handler(messages, currentCall);
    const text = typeof message.content === "string" ? message.content : "";

    if (text.length > 0 && runManager) {
      const midpoint = Math.ceil(text.length / 2);
      for (const piece of [text.slice(0, midpoint), text.slice(midpoint)]) {
        if (piece.length > 0) {
          await runManager.handleLLMNewToken(piece);
        }
      }
    }

    return {
      generations: [
        {
          text,
          message,
        },
      ],
    };
  }

  async *_streamResponseChunks(
    messages: BaseMessage[],
    _options: this["ParsedCallOptions"],
    runManager?: CallbackManagerForLLMRun
  ): AsyncGenerator<ChatGenerationChunk> {
    const currentCall = this.callIndex;
    this.callIndex += 1;
    const message = this.handler(messages, currentCall);
    const text = typeof message.content === "string" ? message.content : "";

    if (text.length > 0) {
      const midpoint = Math.ceil(text.length / 2);
      const pieces = [text.slice(0, midpoint), text.slice(midpoint)].filter(
        (p) => p.length > 0
      );
      for (let i = 0; i < pieces.length; i += 1) {
        const piece = pieces[i];
        await runManager?.handleLLMNewToken(piece);
        yield new ChatGenerationChunk({
          text: piece,
          message: new AIMessageChunk({
            content: piece,
            tool_calls: i === pieces.length - 1 ? message.tool_calls : undefined,
          }),
        });
      }
      return;
    }

    yield new ChatGenerationChunk({
      text: "",
      message: new AIMessageChunk({
        content: "",
        tool_calls: message.tool_calls,
      }),
    });
  }
}

function createFakeStreamingModel(
  handler: (messages: BaseMessage[], callIndex: number) => AIMessage
): ChatModelLike {
  return new FakeStreamingChatModel(handler);
}

const SAMPLE_RATES: ExchangeRatesSnapshot = {
  bcvUsd: 54.2,
  parallelUsd: 68.5,
  capturedAt: "2026-12-07T15:00:00Z",
  sourceUri: "harpy://rates/latest",
};

function createFindBestPlacesTool(
  impl: (input: { items: Array<{ query: string }>; region?: string }) => Promise<string>
) {
  return new DynamicStructuredTool({
    name: "find_best_places_to_buy",
    description: "Find cheapest stores for items",
    schema: z.object({
      items: z.array(z.object({ query: z.string() })),
      region: z.enum(["all", "la-guaira", "caracas"]).optional(),
    }),
    func: impl,
  });
}

async function collectEvents(
  iterable: AsyncIterable<BaseEvent>
): Promise<BaseEvent[]> {
  const events: BaseEvent[] = [];
  for await (const event of iterable) {
    events.push(event);
  }
  return events;
}

describe("LangGraph -> AG-UI Bridge", () => {
  it("streams RUN_STARTED, STEP_*, TOOL_CALL_*, STATE_SNAPSHOT, TEXT_MESSAGE_*, RUN_FINISHED and encodes SSE frames", async () => {
    const shoppingPlan = {
      region: "la-guaira",
      bestSingleStore: {
        retailerName: "Forum La Guaira",
        totalUsd: 3.1,
      },
      optimalSplit: {
        totalUsd: 2.85,
        savingsPct: 8.1,
      },
    };

    const fakeTool = createFindBestPlacesTool(async () =>
      JSON.stringify(shoppingPlan)
    );

    const model = createFakeStreamingModel((_msgs, idx) => {
      if (idx === 0) {
        return new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "tc_happy_1",
              name: "find_best_places_to_buy",
              args: { items: [{ query: "harina PAN" }], region: "la-guaira" },
            },
          ],
        });
      }
      return new AIMessage({
        content: "La opción más económica está en Forum La Guaira por $3.10.",
      });
    });

    const graph = buildHarpyGraph({
      model,
      tools: [fakeTool],
      readRates: async () => SAMPLE_RATES,
      checkpointer: new MemorySaver(),
    });

    const events = await collectEvents(
      streamLangGraphAsAgUiEvents({
        graph,
        input: {
          threadId: "thread-happy-1",
          runId: "run-1",
          messages: [{ id: "u-1", role: "user", content: "¿Dónde compro harina PAN?" }],
        },
        mcpTarget: "go",
        mcpEndpoint: "http://127.0.0.1:3003/mcp",
        region: "la-guaira",
        recursionLimit: 8,
      })
    );

    expect(events[0]?.type).toBe(EventType.RUN_STARTED);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);

    const stepStarts = events
      .filter((e) => e.type === EventType.STEP_STARTED)
      .map((e) => String((e as Record<string, unknown>).stepName));
    expect(stepStarts).toEqual(["load_context", "agent", "tools", "agent"]);

    const toolStart = events.find((e) => e.type === EventType.TOOL_CALL_START) as
      | Record<string, unknown>
      | undefined;
    const toolResult = events.find((e) => e.type === EventType.TOOL_CALL_RESULT) as
      | Record<string, unknown>
      | undefined;
    expect(toolStart?.toolCallId).toBe("tc_happy_1");
    expect(toolStart?.toolCallName).toBe("find_best_places_to_buy");
    expect(toolResult?.toolCallId).toBe("tc_happy_1");
    expect(JSON.parse(String(toolResult?.content || "{}"))).toEqual(shoppingPlan);

    const textStarts = events.filter((e) => e.type === EventType.TEXT_MESSAGE_START);
    const textDeltas = events
      .filter((e) => e.type === EventType.TEXT_MESSAGE_CONTENT)
      .map((e) => String((e as Record<string, unknown>).delta));
    const textEnds = events.filter((e) => e.type === EventType.TEXT_MESSAGE_END);
    expect(textStarts.length).toBe(1);
    expect(textEnds.length).toBe(1);
    expect(textDeltas.join("")).toBe(
      "La opción más económica está en Forum La Guaira por $3.10."
    );
    expect(toolResult?.metadata).toBeUndefined();

    const snapshots = events
      .filter((e) => e.type === EventType.STATE_SNAPSHOT)
      .map((e) => (e as Record<string, unknown>).snapshot as AgentSharedState);
    const finalSnapshot = snapshots.at(-1);
    expect(finalSnapshot?.rates?.bcvUsd).toBe(54.2);
    expect(finalSnapshot?.lastShoppingPlan).toEqual(shoppingPlan);
    expect(finalSnapshot?.mcpTarget).toBe("go");
    expect(finalSnapshot?.stepCount).toBe(4);

    // Also verify createAgUiSseResponse emits valid SSE frames via @ag-ui/encoder.
    const sseModel = createFakeStreamingModel(() =>
      new AIMessage({ content: "Respuesta directa." })
    );
    const sseGraph = buildHarpyGraph({
      model: sseModel,
      tools: [fakeTool],
      readRates: async () => SAMPLE_RATES,
      checkpointer: new MemorySaver(),
    });
    let closed = false;
    const response = createAgUiSseResponse(
      {
        graph: sseGraph,
        input: {
          threadId: "thread-sse-1",
          runId: "run-sse-1",
          messages: [{ id: "u-sse", role: "user", content: "Hola" }],
        },
        mcpTarget: "ts",
        mcpEndpoint: "http://127.0.0.1:3002/mcp",
        region: "all",
        recursionLimit: 8,
      },
      async () => {
        closed = true;
      }
    );

    const bodyText = await response.text();
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    expect(bodyText).toContain('"type":"RUN_STARTED"');
    expect(bodyText).toContain('"type":"RUN_FINISHED"');
    expect(closed).toBe(true);
  });

  it("recovers cleanly when MCP tool returns isError: true and retries in the next step", async () => {
    const calls: string[] = [];
    const retryTool = createFindBestPlacesTool(async (input) => {
      const q = input.items[0]?.query ?? "";
      calls.push(q);
      if (q === "slug-malo") {
        return JSON.stringify({
          isError: true,
          error: {
            code: "PRODUCT_SLUG_NOT_FOUND",
            message: "No product matched slug-malo",
            suggestions: [{ slug: "harina-maiz-precocida" }],
          },
        });
      }
      return JSON.stringify({
        bestSingleStore: { retailerName: "Gama", totalUsd: 1.25 },
      });
    });

    const model = createFakeStreamingModel((_msgs, idx) => {
      if (idx === 0) {
        return new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "tc_retry_1",
              name: "find_best_places_to_buy",
              args: { items: [{ query: "slug-malo" }] },
            },
          ],
        });
      }
      if (idx === 1) {
        return new AIMessage({
          content: "",
          tool_calls: [
            {
              id: "tc_retry_2",
              name: "find_best_places_to_buy",
              args: { items: [{ query: "harina-maiz-precocida" }] },
            },
          ],
        });
      }
      return new AIMessage({
        content: "Corregí la búsqueda: el mejor precio está en Gama ($1.25).",
      });
    });

    const graph = buildHarpyGraph({
      model,
      tools: [retryTool],
      readRates: async () => SAMPLE_RATES,
      checkpointer: new MemorySaver(),
    });

    const events = await collectEvents(
      streamLangGraphAsAgUiEvents({
        graph,
        input: {
          threadId: "thread-retry-1",
          runId: "run-retry-1",
          messages: [{ id: "u-r1", role: "user", content: "Busca slug-malo" }],
        },
        mcpTarget: "go",
        mcpEndpoint: "http://127.0.0.1:3003/mcp",
        region: "all",
        recursionLimit: 8,
      })
    );

    expect(calls).toEqual(["slug-malo", "harina-maiz-precocida"]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);

    const toolResults = events.filter(
      (e) => e.type === EventType.TOOL_CALL_RESULT
    ) as Array<Record<string, unknown>>;
    expect(toolResults[0]?.metadata).toEqual({ isError: true });
    expect(toolResults[1]?.metadata).toBeUndefined();

    const snapshots = events
      .filter((e) => e.type === EventType.STATE_SNAPSHOT)
      .map((e) => (e as Record<string, unknown>).snapshot as AgentSharedState);

    const sawToolErrorSnapshot = snapshots.some(
      (s) => s.lastToolError?.toolName === "find_best_places_to_buy"
    );
    expect(sawToolErrorSnapshot).toBe(true);
    expect(snapshots.at(-1)?.lastShoppingPlan).toEqual({
      bestSingleStore: { retailerName: "Gama", totalUsd: 1.25 },
    });
  });

  it("stops at recursionLimit=8 and emits RUN_ERROR with RECURSION_LIMIT_REACHED", async () => {
    const loopTool = createFindBestPlacesTool(async () =>
      JSON.stringify({ isError: true, error: { message: "Still wrong" } })
    );

    const infiniteModel = createFakeStreamingModel((_msgs, idx) =>
      new AIMessage({
        content: "",
        tool_calls: [
          {
            id: `tc_loop_${idx}`,
            name: "find_best_places_to_buy",
            args: { items: [{ query: `attempt-${idx}` }] },
          },
        ],
      })
    );

    const graph = buildHarpyGraph({
      model: infiniteModel,
      tools: [loopTool],
      readRates: async () => SAMPLE_RATES,
      checkpointer: new MemorySaver(),
    });

    const events = await collectEvents(
      streamLangGraphAsAgUiEvents({
        graph,
        input: {
          threadId: "thread-limit-1",
          runId: "run-limit-1",
          messages: [{ id: "u-lim", role: "user", content: "Loop test" }],
        },
        mcpTarget: "go",
        mcpEndpoint: "http://127.0.0.1:3003/mcp",
        region: "all",
        recursionLimit: 8,
      })
    );

    const runError = events.find((e) => e.type === EventType.RUN_ERROR) as
      | { code?: string; message: string }
      | undefined;

    expect(runError?.code).toBe("RECURSION_LIMIT_REACHED");
    expect(runError?.message).toContain("8");
    expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(false);
  });

  it("maintains MemorySaver continuity across turns without duplicating messages", async () => {
    const seenMessageCounts: number[] = [];
    const seenHumanContents: string[][] = [];

    const checkpointer = new MemorySaver();
    const model = createFakeStreamingModel((msgs) => {
      seenMessageCounts.push(msgs.length);
      seenHumanContents.push(
        msgs
          .filter((m) => m._getType() === "human")
          .map((m) => String(m.content))
      );
      return new AIMessage({ content: `Recibido (${msgs.length} msgs)` });
    });

    const graph = buildHarpyGraph({
      model,
      tools: [],
      readRates: async () => SAMPLE_RATES,
      checkpointer,
    });

    await collectEvents(
      streamLangGraphAsAgUiEvents({
        graph,
        input: {
          threadId: "thread-memory-1",
          runId: "run-m1",
          messages: [{ id: "u-m1", role: "user", content: "Hola, busco arroz" }],
        },
        mcpTarget: "go",
        mcpEndpoint: "http://127.0.0.1:3003/mcp",
        region: "caracas",
        recursionLimit: 8,
      })
    );

    await collectEvents(
      streamLangGraphAsAgUiEvents({
        graph,
        input: {
          threadId: "thread-memory-1",
          runId: "run-m2",
          messages: [
            { id: "u-m1", role: "user", content: "Hola, busco arroz" },
            { id: "a-client-1", role: "assistant", content: "Recibido" },
            { id: "u-m2", role: "user", content: "¿Y aceite también?" },
          ],
        },
        mcpTarget: "go",
        mcpEndpoint: "http://127.0.0.1:3003/mcp",
        region: "caracas",
        recursionLimit: 8,
      })
    );

    expect(seenHumanContents[0]).toEqual(["Hola, busco arroz"]);
    expect(seenHumanContents[1]).toEqual([
      "Hola, busco arroz",
      "¿Y aceite también?",
    ]);
    // System + Human1 + AI1 + Human2 = 4 messages (no duplicate Human1 or synthetic AI)
    expect(seenMessageCounts[1]).toBe(4);
  });
});
