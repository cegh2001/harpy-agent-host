import { EventType, type AGUIEvent } from "@ag-ui/core";
import { describe, expect, it } from "vitest";
import { isToolResultError, parseSseChunkBuffer } from "../src/lib/ag-ui-client";
import {
  applyAgUiEventToThread,
  buildExportTracePayload,
  createInitialThread,
} from "../src/lib/workbench-state";

describe("AG-UI Client & Workbench State Reducer", () => {
  it("parses chunked and CRLF SSE streams cleanly without losing partial trailing frames", () => {
    const chunk1 =
      'data: {"type":"RUN_STARTED","threadId":"t1","runId":"r1"}\r\n\r\n' +
      'data: {"type":"STEP_STARTED","stepName":';
    const first = parseSseChunkBuffer(chunk1);

    expect(first.events).toHaveLength(1);
    expect(first.events[0]?.type).toBe(EventType.RUN_STARTED);
    expect(first.remainder).toBe('data: {"type":"STEP_STARTED","stepName":');

    const chunk2 = `${first.remainder}"load_context"}\n\ndata: {"type":"RUN_FINISHED","threadId":"t1","runId":"r1"}\n\n`;
    const second = parseSseChunkBuffer(chunk2);

    expect(second.events).toHaveLength(2);
    expect(second.events[0]?.type).toBe(EventType.STEP_STARTED);
    expect(second.events[1]?.type).toBe(EventType.RUN_FINISHED);
    expect(second.remainder).toBe("");
  });

  it("reduces a full AG-UI turn onto messages, sharedState, and RunTrace", () => {
    let thread = createInitialThread({
      threadId: "thread-eval-1",
      title: "Hilo #1",
      mcpTarget: "go",
      mcpEndpoint: "http://127.0.0.1:3003/mcp",
      region: "la-guaira",
      recursionLimit: 8,
    });

    const shoppingPlan = {
      region: "la-guaira",
      singleStoreRanking: [
        {
          retailerName: "Forum La Guaira",
          totalUsdBcv: 3.1,
          coveredCount: 1,
          requestedAvailableCount: 1,
        },
      ],
    };

    const sequence: Array<[AGUIEvent, number]> = [
      [{ type: EventType.RUN_STARTED, threadId: "thread-eval-1", runId: "run-1" }, 1000],
      [{ type: EventType.STEP_STARTED, stepName: "load_context" }, 1010],
      [
        {
          type: EventType.STATE_SNAPSHOT,
          snapshot: {
            ...thread.sharedState,
            activeStep: "load_context",
            stepCount: 1,
            rates: {
              bcvUsd: 54.2,
              parallelUsd: 68.5,
              capturedAt: "2026-12-09T12:00:00Z",
              sourceUri: "harpy://rates/latest",
            },
          },
        },
        1030,
      ],
      [{ type: EventType.STEP_FINISHED, stepName: "load_context" }, 1040],
      [{ type: EventType.STEP_STARTED, stepName: "tools" }, 1050],
      [
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "tc-1",
          toolCallName: "find_best_places_to_buy",
        },
        1060,
      ],
      [
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: "tc-1",
          delta: '{"items":[{"query":"harina PAN"}]}',
        },
        1065,
      ],
      [{ type: EventType.TOOL_CALL_END, toolCallId: "tc-1" }, 1070],
      [
        {
          type: EventType.TOOL_CALL_RESULT,
          messageId: "tm-1",
          toolCallId: "tc-1",
          role: "tool",
          content: JSON.stringify(shoppingPlan),
        },
        1180,
      ],
      [
        {
          type: EventType.STATE_SNAPSHOT,
          snapshot: {
            ...thread.sharedState,
            activeStep: null,
            stepCount: 3,
            rates: {
              bcvUsd: 54.2,
              parallelUsd: 68.5,
              capturedAt: "2026-12-09T12:00:00Z",
              sourceUri: "harpy://rates/latest",
            },
            lastShoppingPlan: shoppingPlan,
          },
        },
        1190,
      ],
      [{ type: EventType.STEP_FINISHED, stepName: "tools" }, 1195],
      [
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: "a-1",
          role: "assistant",
        },
        1210,
      ],
      [
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "a-1",
          delta: "Conviene comprar en ",
        },
        1220,
      ],
      [
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "a-1",
          delta: "Forum La Guaira ($3.10).",
        },
        1240,
      ],
      [{ type: EventType.TEXT_MESSAGE_END, messageId: "a-1" }, 1250],
      [{ type: EventType.RUN_FINISHED, threadId: "thread-eval-1", runId: "run-1" }, 1260],
    ];

    for (const [ev, ts] of sequence) {
      thread = applyAgUiEventToThread(thread, ev, ts);
    }

    expect(thread.messages).toHaveLength(1);
    expect(thread.messages[0]?.content).toBe(
      "Conviene comprar en Forum La Guaira ($3.10)."
    );
    expect(thread.messages[0]?.isStreaming).toBe(false);
    expect(thread.sharedState.rates?.bcvUsd).toBe(54.2);
    expect(thread.sharedState.lastShoppingPlan).toEqual(shoppingPlan);

    const run = thread.runs[0];
    expect(run?.status).toBe("finished");
    expect(run?.durationMs).toBe(260);
    expect(run?.steps.map((s) => s.stepName)).toEqual(["load_context", "tools"]);
    expect(run?.toolCalls[0]?.durationMs).toBe(120);
    expect(run?.hadToolErrorRetry).toBe(false);
  });

  it("flags isError tool retries and captures RECURSION_LIMIT_REACHED in RunTrace", () => {
    let thread = createInitialThread({
      threadId: "thread-err-1",
      title: "Hilo Error",
      mcpTarget: "ts",
      mcpEndpoint: "http://127.0.0.1:3002/mcp",
    });

    const errResultEvent: AGUIEvent = {
      type: EventType.TOOL_CALL_RESULT,
      messageId: "tm-err",
      toolCallId: "tc-err",
      role: "tool",
      metadata: { isError: true },
      content: JSON.stringify({
        error: "PRODUCT_SLUG_NOT_FOUND",
        suggestions: [{ slug: "harina-maiz-precocida" }],
      }),
    };
    expect(isToolResultError(errResultEvent)).toBe(true);

    const events: Array<[AGUIEvent, number]> = [
      [{ type: EventType.RUN_STARTED, threadId: "thread-err-1", runId: "run-err" }, 2000],
      [
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: "tc-err",
          toolCallName: "compare_product_prices",
        },
        2010,
      ],
      [errResultEvent, 2060],
      [
        {
          type: EventType.RUN_ERROR,
          code: "RECURSION_LIMIT_REACHED",
          message: "LangGraph stopped after reaching recursionLimit=8 without converging.",
        },
        2150,
      ],
    ];

    for (const [ev, ts] of events) {
      thread = applyAgUiEventToThread(thread, ev, ts);
    }

    const run = thread.runs[0];
    expect(run?.hadToolErrorRetry).toBe(true);
    expect(run?.toolCalls[0]?.isError).toBe(true);
    expect(run?.status).toBe("error");
    expect(run?.errorCode).toBe("RECURSION_LIMIT_REACHED");

    const exported = buildExportTracePayload(thread);
    expect(exported.threadId).toBe("thread-err-1");
    expect(exported.runs).toHaveLength(1);
    expect(exported.runs[0]?.hadToolErrorRetry).toBe(true);
    expect(exported.runs[0]?.events).toHaveLength(4);
  });
});
