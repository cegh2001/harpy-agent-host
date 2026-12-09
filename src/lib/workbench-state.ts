import { EventType, type AGUIEvent } from "@ag-ui/core";
import type { McpTarget } from "@/agent/config";
import type { AgentSharedState, RegionSelection } from "@/agent/state";
import { isToolResultError } from "./ag-ui-client";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  runId?: string;
  isStreaming?: boolean;
}

export interface ToolCallTrace {
  toolCallId: string;
  toolCallName: string;
  argsText: string;
  resultText?: string;
  isError: boolean;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}

export interface StepTrace {
  stepName: string;
  stepNumber: number;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}

export interface TraceEventEntry {
  seq: number;
  receivedAt: number;
  offsetMs: number;
  event: AGUIEvent;
}

export interface RunTrace {
  runId: string;
  mcpTarget: McpTarget;
  region: RegionSelection;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  status: "running" | "finished" | "error";
  errorCode?: string;
  errorMessage?: string;
  steps: StepTrace[];
  toolCalls: ToolCallTrace[];
  events: TraceEventEntry[];
  hadToolErrorRetry: boolean;
}

export interface WorkbenchThread {
  threadId: string;
  title: string;
  createdAt: number;
  messages: ChatMessage[];
  runs: RunTrace[];
  sharedState: AgentSharedState;
}

export function createInitialThread(params: {
  threadId: string;
  title: string;
  mcpTarget: McpTarget;
  mcpEndpoint: string;
  region?: RegionSelection;
  recursionLimit?: number;
  createdAt?: number;
}): WorkbenchThread {
  return {
    threadId: params.threadId,
    title: params.title,
    createdAt: params.createdAt ?? 0,
    messages: [],
    runs: [],
    sharedState: {
      mcpTarget: params.mcpTarget,
      mcpEndpoint: params.mcpEndpoint,
      region: params.region ?? "all",
      recursionLimit: params.recursionLimit ?? 8,
      activeStep: null,
      stepCount: 0,
      rates: null,
      lastShoppingPlan: null,
      lastToolError: null,
    },
  };
}

function updateRunById(
  runs: RunTrace[],
  runId: string,
  updater: (run: RunTrace) => RunTrace
): RunTrace[] {
  return runs.map((run) => (run.runId === runId ? updater(run) : run));
}

function appendTraceEvent(
  run: RunTrace,
  event: AGUIEvent,
  receivedAt: number
): RunTrace {
  const entry: TraceEventEntry = {
    seq: run.events.length + 1,
    receivedAt,
    offsetMs: Math.max(0, receivedAt - run.startedAt),
    event,
  };
  return {
    ...run,
    events: [...run.events, entry],
  };
}

function serializeResultContent(
  content: string | Array<{ type: string; text?: string }>
): string {
  if (typeof content === "string") return content;
  return JSON.stringify(content);
}

/**
 * Pure reducer mapping every standard AG-UI protocol event onto the active
 * thread's chat stream, shared state snapshot, and LangGraph telemetry trace.
 */
export function applyAgUiEventToThread(
  thread: WorkbenchThread,
  event: AGUIEvent,
  receivedAt = Date.now()
): WorkbenchThread {
  if (event.type === EventType.RUN_STARTED) {
    const existingIdx = thread.runs.findIndex((r) => r.runId === event.runId);
    const baseRun: RunTrace = {
      runId: event.runId,
      mcpTarget: thread.sharedState.mcpTarget,
      region: thread.sharedState.region,
      startedAt: receivedAt,
      status: "running",
      steps: [],
      toolCalls: [],
      events: [],
      hadToolErrorRetry: false,
    };

    const nextRuns =
      existingIdx >= 0
        ? updateRunById(thread.runs, event.runId, (r) =>
            appendTraceEvent({ ...r, status: "running" }, event, receivedAt)
          )
        : [...thread.runs, appendTraceEvent(baseRun, event, receivedAt)];

    return {
      ...thread,
      runs: nextRuns,
    };
  }

  const activeRun =
    [...thread.runs].reverse().find((r) => r.status === "running") ??
    thread.runs.at(-1);

  if (!activeRun) {
    if (event.type === EventType.STATE_SNAPSHOT) {
      return {
        ...thread,
        sharedState: event.snapshot as AgentSharedState,
      };
    }
    return thread;
  }

  const targetRunId = activeRun.runId;

  switch (event.type) {
    case EventType.STATE_SNAPSHOT: {
      const snapshot = event.snapshot as AgentSharedState;
      return {
        ...thread,
        sharedState: snapshot,
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(
            {
              ...run,
              mcpTarget: snapshot.mcpTarget ?? run.mcpTarget,
              region: snapshot.region ?? run.region,
            },
            event,
            receivedAt
          )
        ),
      };
    }

    case EventType.STEP_STARTED: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) => {
          const nextStep: StepTrace = {
            stepName: event.stepName,
            stepNumber: run.steps.length + 1,
            startedAt: receivedAt,
          };
          return appendTraceEvent(
            { ...run, steps: [...run.steps, nextStep] },
            event,
            receivedAt
          );
        }),
      };
    }

    case EventType.STEP_FINISHED: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) => {
          const nextSteps = [...run.steps];
          for (let i = nextSteps.length - 1; i >= 0; i -= 1) {
            if (
              nextSteps[i].stepName === event.stepName &&
              nextSteps[i].finishedAt === undefined
            ) {
              nextSteps[i] = {
                ...nextSteps[i],
                finishedAt: receivedAt,
                durationMs: Math.max(0, receivedAt - nextSteps[i].startedAt),
              };
              break;
            }
          }
          return appendTraceEvent({ ...run, steps: nextSteps }, event, receivedAt);
        }),
      };
    }

    case EventType.TEXT_MESSAGE_START: {
      const exists = thread.messages.some((m) => m.id === event.messageId);
      const nextMessages: ChatMessage[] = exists
        ? thread.messages.map((m) =>
            m.id === event.messageId ? { ...m, isStreaming: true } : m
          )
        : [
            ...thread.messages,
            {
              id: event.messageId,
              role: "assistant",
              content: "",
              createdAt: receivedAt,
              runId: targetRunId,
              isStreaming: true,
            },
          ];

      return {
        ...thread,
        messages: nextMessages,
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(run, event, receivedAt)
        ),
      };
    }

    case EventType.TEXT_MESSAGE_CONTENT: {
      const exists = thread.messages.some((m) => m.id === event.messageId);
      const nextMessages: ChatMessage[] = exists
        ? thread.messages.map((m) =>
            m.id === event.messageId
              ? { ...m, content: `${m.content}${event.delta}` }
              : m
          )
        : [
            ...thread.messages,
            {
              id: event.messageId,
              role: "assistant",
              content: event.delta,
              createdAt: receivedAt,
              runId: targetRunId,
              isStreaming: true,
            },
          ];

      return {
        ...thread,
        messages: nextMessages,
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(run, event, receivedAt)
        ),
      };
    }

    case EventType.TEXT_MESSAGE_END: {
      return {
        ...thread,
        messages: thread.messages.map((m) =>
          m.id === event.messageId ? { ...m, isStreaming: false } : m
        ),
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(run, event, receivedAt)
        ),
      };
    }

    case EventType.TOOL_CALL_START: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) => {
          const nextTool: ToolCallTrace = {
            toolCallId: event.toolCallId,
            toolCallName: event.toolCallName,
            argsText: "",
            isError: false,
            startedAt: receivedAt,
          };
          return appendTraceEvent(
            { ...run, toolCalls: [...run.toolCalls, nextTool] },
            event,
            receivedAt
          );
        }),
      };
    }

    case EventType.TOOL_CALL_ARGS: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) => {
          const nextTools = run.toolCalls.map((tc) =>
            tc.toolCallId === event.toolCallId
              ? { ...tc, argsText: `${tc.argsText}${event.delta}` }
              : tc
          );
          return appendTraceEvent({ ...run, toolCalls: nextTools }, event, receivedAt);
        }),
      };
    }

    case EventType.TOOL_CALL_END: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(run, event, receivedAt)
        ),
      };
    }

    case EventType.TOOL_CALL_RESULT: {
      const resultText = serializeResultContent(event.content);
      const isError = isToolResultError(event);

      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) => {
          const nextTools = run.toolCalls.map((tc) =>
            tc.toolCallId === event.toolCallId
              ? {
                  ...tc,
                  resultText,
                  isError,
                  finishedAt: receivedAt,
                  durationMs: Math.max(0, receivedAt - tc.startedAt),
                }
              : tc
          );
          return appendTraceEvent(
            {
              ...run,
              toolCalls: nextTools,
              hadToolErrorRetry: run.hadToolErrorRetry || isError,
            },
            event,
            receivedAt
          );
        }),
      };
    }

    case EventType.RUN_FINISHED: {
      return {
        ...thread,
        sharedState: {
          ...thread.sharedState,
          activeStep: null,
        },
        messages: thread.messages.map((m) =>
          m.runId === event.runId ? { ...m, isStreaming: false } : m
        ),
        runs: updateRunById(thread.runs, event.runId, (run) =>
          appendTraceEvent(
            {
              ...run,
              status: "finished",
              finishedAt: receivedAt,
              durationMs: Math.max(0, receivedAt - run.startedAt),
            },
            event,
            receivedAt
          )
        ),
      };
    }

    case EventType.RUN_ERROR: {
      return {
        ...thread,
        sharedState: {
          ...thread.sharedState,
          activeStep: null,
        },
        messages: thread.messages.map((m) =>
          m.runId === targetRunId ? { ...m, isStreaming: false } : m
        ),
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(
            {
              ...run,
              status: "error",
              errorCode: event.code ?? "RUN_ERROR",
              errorMessage: event.message,
              finishedAt: receivedAt,
              durationMs: Math.max(0, receivedAt - run.startedAt),
            },
            event,
            receivedAt
          )
        ),
      };
    }

    default: {
      return {
        ...thread,
        runs: updateRunById(thread.runs, targetRunId, (run) =>
          appendTraceEvent(run, event, receivedAt)
        ),
      };
    }
  }
}

export function buildExportTracePayload(thread: WorkbenchThread) {
  return {
    exportedAt: new Date().toISOString(),
    threadId: thread.threadId,
    title: thread.title,
    messageCount: thread.messages.length,
    sharedState: thread.sharedState,
    runs: thread.runs.map((run) => ({
      runId: run.runId,
      mcpTarget: run.mcpTarget,
      region: run.region,
      status: run.status,
      durationMs: run.durationMs ?? null,
      stepCount: run.steps.length,
      hadToolErrorRetry: run.hadToolErrorRetry,
      errorCode: run.errorCode ?? null,
      errorMessage: run.errorMessage ?? null,
      steps: run.steps,
      toolCalls: run.toolCalls,
      events: run.events,
    })),
  };
}
