"use client";

import { useEffect, useRef, useState } from "react";
import { EventType, type RunAgentInput } from "@ag-ui/core";
import { Cpu, MapPin, MessageSquarePlus, Server } from "lucide-react";
import type { McpTarget } from "@/agent/config";
import type { RegionSelection } from "@/agent/state";
import { streamAgUiTurn } from "@/lib/ag-ui-client";
import {
  applyAgUiEventToThread,
  createInitialThread,
  type WorkbenchThread,
} from "@/lib/workbench-state";
import { ChatPanel } from "./chat-panel";
import { TraceInspector } from "./trace-inspector";

interface HealthResponse {
  status: string;
  defaultMcpTarget: McpTarget;
  mcpEndpoints: {
    go: string;
    ts: string;
  };
  recursionLimit: number;
  model: string;
  hasGeminiKey: boolean;
}

const DEFAULT_ENDPOINTS = {
  go: "http://127.0.0.1:3003/mcp",
  ts: "http://127.0.0.1:3002/mcp",
};

export function AgentWorkbench() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [mcpTarget, setMcpTarget] = useState<McpTarget>("go");
  const [region, setRegion] = useState<RegionSelection>("all");
  const [threads, setThreads] = useState<WorkbenchThread[]>(() => [
    createInitialThread({
      threadId: "thread-1",
      title: "Hilo #1",
      mcpTarget: "go",
      mcpEndpoint: DEFAULT_ENDPOINTS.go,
      region: "all",
      recursionLimit: 8,
    }),
  ]);
  const [activeThreadId, setActiveThreadId] = useState("thread-1");
  const [streamingThreadId, setStreamingThreadId] = useState<string | null>(
    null
  );
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/health")
      .then((res) => (res.ok ? (res.json() as Promise<HealthResponse>) : null))
      .then((data) => {
        if (!data || cancelled) return;
        setHealth(data);
        setMcpTarget(data.defaultMcpTarget);
        setThreads((prev) =>
          prev.map((t) =>
            t.runs.length === 0
              ? {
                  ...t,
                  sharedState: {
                    ...t.sharedState,
                    mcpTarget: data.defaultMcpTarget,
                    mcpEndpoint: data.mcpEndpoints[data.defaultMcpTarget],
                    recursionLimit: data.recursionLimit,
                  },
                }
              : t
          )
        );
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  const endpoints = health?.mcpEndpoints ?? DEFAULT_ENDPOINTS;
  const recursionLimit = health?.recursionLimit ?? 8;

  const activeThread =
    threads.find((t) => t.threadId === activeThreadId) ?? threads[0];
  const isStreaming = streamingThreadId === activeThread.threadId;

  const updateThread = (
    threadId: string,
    updater: (prev: WorkbenchThread) => WorkbenchThread
  ) => {
    setThreads((prev) =>
      prev.map((thread) =>
        thread.threadId === threadId ? updater(thread) : thread
      )
    );
  };

  const handleSelectMcpTarget = (nextTarget: McpTarget) => {
    setMcpTarget(nextTarget);
    updateThread(activeThread.threadId, (t) => ({
      ...t,
      sharedState: {
        ...t.sharedState,
        mcpTarget: nextTarget,
        mcpEndpoint: endpoints[nextTarget],
      },
    }));
  };

  const handleSelectRegion = (nextRegion: RegionSelection) => {
    setRegion(nextRegion);
    updateThread(activeThread.threadId, (t) => ({
      ...t,
      sharedState: {
        ...t.sharedState,
        region: nextRegion,
      },
    }));
  };

  const handleCreateThread = () => {
    if (isStreaming) return;
    const nextNum = threads.length + 1;
    const newThreadId = `thread-${nextNum}-${Date.now().toString(36)}`;
    const nextThread = createInitialThread({
      threadId: newThreadId,
      title: `Hilo #${nextNum}`,
      mcpTarget,
      mcpEndpoint: endpoints[mcpTarget],
      region,
      recursionLimit,
      createdAt: Date.now(),
    });
    setThreads((prev) => [...prev, nextThread]);
    setActiveThreadId(newThreadId);
  };

  const handleStopStream = () => {
    abortControllerRef.current?.abort();
  };

  const handleSendMessage = async (content: string) => {
    if (streamingThreadId !== null) return;

    const targetThread = activeThread;
    const now = Date.now();
    const userMessageId = `u-${targetThread.messages.length + 1}-${now.toString(36)}`;
    const runId = `run-${targetThread.runs.length + 1}-${now.toString(36)}`;

    const userMsg = {
      id: userMessageId,
      role: "user" as const,
      content,
      createdAt: now,
    };

    const nextMessages = [...targetThread.messages, userMsg];

    updateThread(targetThread.threadId, (t) => ({
      ...t,
      title:
        t.messages.length === 0
          ? content.slice(0, 34) + (content.length > 34 ? "…" : "")
          : t.title,
      messages: [...t.messages, userMsg],
      sharedState: {
        ...t.sharedState,
        mcpTarget,
        mcpEndpoint: endpoints[mcpTarget],
        region,
      },
    }));

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setStreamingThreadId(targetThread.threadId);

    const agUiInput: RunAgentInput = {
      threadId: targetThread.threadId,
      runId,
      state: {
        mcpTarget,
        region,
      },
      messages: nextMessages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
      })),
      tools: [],
      context: [],
      forwardedProps: {
        mcpTarget,
        region,
      },
    };

    try {
      await streamAgUiTurn({
        input: agUiInput,
        signal: controller.signal,
        onEvent: (event) => {
          const ts = Date.now();
          updateThread(targetThread.threadId, (prev) =>
            applyAgUiEventToThread(prev, event, ts)
          );
        },
      });
    } catch (error) {
      const ts = Date.now();
      const isAbort =
        error instanceof DOMException && error.name === "AbortError";
      const message = isAbort
        ? "Turno cancelado manualmente por el usuario."
        : error instanceof Error
          ? error.message
          : "Error de conexión con /api/agent.";

      updateThread(targetThread.threadId, (prev) => {
        const hasRun = prev.runs.some((r) => r.runId === runId);
        const seeded = hasRun
          ? prev
          : applyAgUiEventToThread(
              prev,
              {
                type: EventType.RUN_STARTED,
                timestamp: ts,
                threadId: targetThread.threadId,
                runId,
              },
              ts
            );
        return applyAgUiEventToThread(
          seeded,
          {
            type: EventType.RUN_ERROR,
            timestamp: ts,
            code: isAbort ? "ABORTED_BY_USER" : "CLIENT_STREAM_ERROR",
            message,
          },
          ts
        );
      });
    } finally {
      abortControllerRef.current = null;
      setStreamingThreadId(null);
    }
  };

  const rates = activeThread.sharedState.rates;

  return (
    <div className="telemetry-grid flex h-screen flex-col overflow-hidden bg-[#0B0D11] text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0D1017]/95 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 font-mono text-xs font-bold text-emerald-300">
            HR
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-slate-100">
                Harpy Agent Host
              </h1>
              <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                LangGraph + MCP + AG-UI
              </span>
            </div>
            <p className="font-mono text-[11px] text-slate-400">
              {health?.model ?? "gemini-2.5-flash"} · recursionLimit={recursionLimit}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Rates pill fed live by AG-UI STATE_SNAPSHOT from load_context */}
          <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-[#131720] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 lg:flex">
            <Cpu className="h-3.5 w-3.5 text-emerald-400" />
            {rates ? (
              <span className="tabular-nums">
                BCV {rates.bcvUsd ?? "N/D"} Bs · Par {rates.parallelUsd ?? "N/D"} Bs
              </span>
            ) : (
              <span className="text-slate-500">Tasas: esperando turno</span>
            )}
          </div>

          {/* MCP backend toggle: Go (:3003) vs TS (:3002) */}
          <div
            role="group"
            aria-label="Selector de servidor MCP"
            className="inline-flex items-center rounded-lg border border-slate-800 bg-[#131720] p-0.5 font-mono text-[11px]"
          >
            <span className="px-2 text-slate-500">
              <Server className="inline h-3 w-3" />
            </span>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => handleSelectMcpTarget("go")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                mcpTarget === "go"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Go :3003
            </button>
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => handleSelectMcpTarget("ts")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                mcpTarget === "ts"
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              TS :3002
            </button>
          </div>

          {/* Region filter */}
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#131720] px-2.5 py-1.5 text-xs text-slate-300">
            <MapPin className="h-3.5 w-3.5 text-slate-400" />
            <select
              aria-label="Región"
              value={region}
              disabled={isStreaming}
              onChange={(e) =>
                handleSelectRegion(e.target.value as RegionSelection)
              }
              className="bg-transparent text-xs text-slate-200 focus:outline-none"
            >
              <option value="all" className="bg-[#131720]">
                Todas las regiones
              </option>
              <option value="la-guaira" className="bg-[#131720]">
                La Guaira
              </option>
              <option value="caracas" className="bg-[#131720]">
                Caracas
              </option>
            </select>
          </label>

          {/* Thread switcher + new thread button */}
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Hilo activo"
              value={activeThread.threadId}
              disabled={isStreaming}
              onChange={(e) => setActiveThreadId(e.target.value)}
              className="max-w-[190px] truncate rounded-lg border border-slate-800 bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:outline-none"
            >
              {threads.map((t) => (
                <option key={t.threadId} value={t.threadId} className="bg-[#131720]">
                  {t.title} ({t.runs.length})
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={isStreaming}
              onClick={handleCreateThread}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#151923] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-40"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Nuevo hilo
            </button>
          </div>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 gap-3 p-3 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
        <ChatPanel
          thread={activeThread}
          mcpTarget={mcpTarget}
          hasGeminiKey={health ? health.hasGeminiKey : null}
          isStreaming={isStreaming}
          onSendMessage={handleSendMessage}
          onStopStream={handleStopStream}
        />

        <TraceInspector thread={activeThread} />
      </main>
    </div>
  );
}
