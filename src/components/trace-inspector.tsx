"use client";

import { useMemo, useState } from "react";
import { EventType, type AGUIEvent } from "@ag-ui/core";
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Gauge,
  Radio,
  Wrench,
} from "lucide-react";
import {
  buildExportTracePayload,
  type RunTrace,
  type TraceEventEntry,
  type WorkbenchThread,
} from "@/lib/workbench-state";

type DisplayRow =
  | {
      kind: "single";
      key: string;
      entry: TraceEventEntry;
    }
  | {
      kind: "delta-group";
      key: string;
      messageId: string;
      chunkCount: number;
      charCount: number;
      firstOffsetMs: number;
      lastOffsetMs: number;
      entries: TraceEventEntry[];
    };

function buildDisplayRows(
  events: TraceEventEntry[],
  groupTextDeltas: boolean
): DisplayRow[] {
  if (!groupTextDeltas) {
    return events.map((entry) => ({
      kind: "single",
      key: `ev-${entry.seq}`,
      entry,
    }));
  }

  const rows: DisplayRow[] = [];
  for (const entry of events) {
    if (entry.event.type === EventType.TEXT_MESSAGE_CONTENT) {
      const msgId = entry.event.messageId;
      const deltaLen = entry.event.delta.length;
      const prev = rows.at(-1);
      if (prev && prev.kind === "delta-group" && prev.messageId === msgId) {
        prev.chunkCount += 1;
        prev.charCount += deltaLen;
        prev.lastOffsetMs = entry.offsetMs;
        prev.entries.push(entry);
      } else {
        rows.push({
          kind: "delta-group",
          key: `grp-${entry.seq}`,
          messageId: msgId,
          chunkCount: 1,
          charCount: deltaLen,
          firstOffsetMs: entry.offsetMs,
          lastOffsetMs: entry.offsetMs,
          entries: [entry],
        });
      }
      continue;
    }

    rows.push({
      kind: "single",
      key: `ev-${entry.seq}`,
      entry,
    });
  }

  return rows;
}

function getEventBadgeStyle(event: AGUIEvent): string {
  switch (event.type) {
    case EventType.RUN_STARTED:
    case EventType.RUN_FINISHED:
      return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
    case EventType.RUN_ERROR:
      return "border-rose-500/45 bg-rose-500/15 text-rose-300";
    case EventType.STEP_STARTED:
    case EventType.STEP_FINISHED:
      return "border-cyan-500/35 bg-cyan-500/10 text-cyan-300";
    case EventType.TOOL_CALL_START:
    case EventType.TOOL_CALL_ARGS:
    case EventType.TOOL_CALL_END:
      return "border-amber-500/35 bg-amber-500/10 text-amber-300";
    case EventType.TOOL_CALL_RESULT: {
      const isErr = Boolean(
        event.metadata && event.metadata.isError === true
      );
      return isErr
        ? "border-rose-500/45 bg-rose-500/15 text-rose-300"
        : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
    }
    case EventType.STATE_SNAPSHOT:
      return "border-indigo-500/35 bg-indigo-500/10 text-indigo-300";
    default:
      return "border-slate-700 bg-slate-800/80 text-slate-300";
  }
}

function summarizeEvent(event: AGUIEvent): string {
  switch (event.type) {
    case EventType.RUN_STARTED:
      return `thread=${event.threadId}`;
    case EventType.RUN_FINISHED:
      return "turno completado";
    case EventType.RUN_ERROR:
      return `${event.code ?? "ERROR"}: ${event.message}`;
    case EventType.STEP_STARTED:
    case EventType.STEP_FINISHED:
      return `nodo "${event.stepName}"`;
    case EventType.TOOL_CALL_START:
      return `${event.toolCallName} (${event.toolCallId.slice(0, 12)})`;
    case EventType.TOOL_CALL_ARGS:
      return event.delta.slice(0, 80);
    case EventType.TOOL_CALL_END:
      return event.toolCallId.slice(0, 12);
    case EventType.TOOL_CALL_RESULT: {
      const text =
        typeof event.content === "string"
          ? event.content
          : JSON.stringify(event.content);
      return text.slice(0, 80);
    }
    case EventType.STATE_SNAPSHOT: {
      const s = event.snapshot as {
        activeStep?: string | null;
        stepCount?: number;
        lastToolError?: { toolName?: string } | null;
      };
      return `step=${s.stepCount ?? 0}${s.activeStep ? ` (${s.activeStep})` : ""}${
        s.lastToolError ? ` · err:${s.lastToolError.toolName ?? "tool"}` : ""
      }`;
    }
    case EventType.TEXT_MESSAGE_START:
    case EventType.TEXT_MESSAGE_END:
      return event.messageId.slice(0, 12);
    case EventType.TEXT_MESSAGE_CONTENT:
      return event.delta;
    default:
      return "";
  }
}

function RunCard({
  run,
  recursionLimit,
  defaultExpanded,
  groupTextDeltas,
}: {
  run: RunTrace;
  recursionLimit: number;
  defaultExpanded: boolean;
  groupTextDeltas: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);

  const rows = useMemo(
    () => buildDisplayRows(run.events, groupTextDeltas),
    [run.events, groupTextDeltas]
  );

  const stepRatioPct = Math.min(
    100,
    Math.round((run.steps.length / Math.max(1, recursionLimit)) * 100)
  );

  const stepTone =
    run.errorCode === "RECURSION_LIMIT_REACHED" ||
    run.steps.length >= recursionLimit
      ? "bg-rose-500 text-rose-300"
      : run.steps.length >= Math.max(1, recursionLimit - 2)
        ? "bg-amber-400 text-amber-300"
        : "bg-cyan-400 text-cyan-300";

  return (
    <div className="rounded-lg border border-slate-800 bg-[#0E1118]">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-[#141923]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <span className="truncate font-mono text-xs font-medium text-slate-100">
            {run.runId}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
              run.mcpTarget === "go"
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-cyan-500/35 bg-cyan-500/10 text-cyan-300"
            }`}
          >
            {run.mcpTarget === "go" ? "Go :3003" : "TS :3002"}
          </span>
          <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            {run.region}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums">
          {run.hadToolErrorRetry ? (
            <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
              isError retry
            </span>
          ) : null}

          <span className="text-slate-400">
            pasos {run.steps.length}/{recursionLimit}
          </span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-400">{run.toolCalls.length} tools</span>
          {run.durationMs !== undefined ? (
            <>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300">{run.durationMs}ms</span>
            </>
          ) : null}

          {run.status === "running" ? (
            <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
              <Radio className="h-3 w-3 animate-pulse" />
              En curso
            </span>
          ) : run.status === "error" ? (
            <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
              <AlertOctagon className="h-3 w-3" />
              {run.errorCode === "RECURSION_LIMIT_REACHED" ? "Límite 8/8" : "Error"}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              OK
            </span>
          )}
        </div>
      </button>

      <div className="h-0.5 w-full bg-slate-800/80">
        <div
          className={`h-full transition-all ${stepTone.split(" ")[0]}`}
          style={{ width: `${stepRatioPct}%` }}
        />
      </div>

      {expanded ? (
        <div className="space-y-2 border-t border-slate-800/80 p-3">
          {run.steps.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {run.steps.map((step) => (
                <span
                  key={`${run.runId}-step-${step.stepNumber}`}
                  className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#141822] px-2 py-0.5 font-mono text-[10px] text-slate-300"
                >
                  <span className="text-cyan-400">#{step.stepNumber}</span>
                  <span>{step.stepName}</span>
                  {step.durationMs !== undefined ? (
                    <span className="text-slate-500 tabular-nums">
                      {step.durationMs}ms
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}

          <div className="divide-y divide-slate-800/70 rounded-md border border-slate-800/80 bg-[#0A0D13]">
            {rows.map((row) => {
              const isSelected = selectedRowKey === row.key;
              if (row.kind === "delta-group") {
                return (
                  <div key={row.key}>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedRowKey(isSelected ? null : row.key)
                      }
                      className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] hover:bg-slate-800/40"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-12 shrink-0 text-right text-[10px] text-slate-500 tabular-nums">
                          +{row.firstOffsetMs}ms
                        </span>
                        <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                          TEXT_MESSAGE_CONTENT
                        </span>
                        <span className="truncate text-slate-400">
                          {row.chunkCount} chunks · {row.charCount} chars
                        </span>
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {isSelected ? "ocultar" : "JSON"}
                      </span>
                    </button>
                    {isSelected ? (
                      <pre className="max-h-48 overflow-auto border-t border-slate-800/60 bg-[#07090D] p-2.5 font-mono text-[10px] text-slate-300">
                        {JSON.stringify(
                          row.entries.map((e) => e.event),
                          null,
                          2
                        )}
                      </pre>
                    ) : null}
                  </div>
                );
              }

              const { entry } = row;
              return (
                <div key={row.key}>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedRowKey(isSelected ? null : row.key)
                    }
                    className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] hover:bg-slate-800/40"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-12 shrink-0 text-right text-[10px] text-slate-500 tabular-nums">
                        +{entry.offsetMs}ms
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${getEventBadgeStyle(
                          entry.event
                        )}`}
                      >
                        {entry.event.type}
                      </span>
                      <span className="truncate text-slate-400">
                        {summarizeEvent(entry.event)}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {isSelected ? "ocultar" : "JSON"}
                    </span>
                  </button>
                  {isSelected ? (
                    <pre className="max-h-56 overflow-auto border-t border-slate-800/60 bg-[#07090D] p-2.5 font-mono text-[10px] text-slate-300">
                      {JSON.stringify(entry.event, null, 2)}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function TraceInspector({ thread }: { thread: WorkbenchThread }) {
  const [activeTab, setActiveTab] = useState<"timeline" | "state">("timeline");
  const [groupTextDeltas, setGroupTextDeltas] = useState(true);

  const runsNewestFirst = useMemo(
    () => [...thread.runs].reverse(),
    [thread.runs]
  );

  const handleExport = () => {
    const payload = buildExportTracePayload(thread);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `harpy-trace-${thread.threadId}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const { sharedState } = thread;
  const stepMeterTone =
    sharedState.stepCount >= sharedState.recursionLimit
      ? "border-rose-500/45 bg-rose-500/15 text-rose-300"
      : sharedState.stepCount >= Math.max(1, sharedState.recursionLimit - 2)
        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
        : "border-cyan-500/35 bg-cyan-500/10 text-cyan-300";

  return (
    <aside className="flex min-h-0 flex-col rounded-xl border border-slate-800/90 bg-[#10131A]/90 shadow-[0_14px_40px_rgba(0,0,0,0.35)]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Inspector de Trazas AG-UI
          </h2>
          <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] text-slate-300">
            {thread.threadId}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums ${stepMeterTone}`}
            title="Pasos actuales vs recursionLimit de LangGraph"
          >
            <Gauge className="h-3 w-3" />
            {sharedState.stepCount}/{sharedState.recursionLimit}
          </span>

          <button
            type="button"
            onClick={handleExport}
            disabled={thread.runs.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#151923] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar JSON
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-[#0D1017]/60 px-4 py-2">
        <div className="inline-flex rounded-lg border border-slate-800 bg-[#0A0D13] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("timeline")}
            className={`rounded-md px-3 py-1 font-medium transition ${
              activeTab === "timeline"
                ? "bg-slate-800 text-slate-100"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Timeline ({thread.runs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("state")}
            className={`rounded-md px-3 py-1 font-medium transition ${
              activeTab === "state"
                ? "bg-slate-800 text-slate-100"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Estado (STATE_SNAPSHOT)
          </button>
        </div>

        {activeTab === "timeline" ? (
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400 select-none">
            <input
              type="checkbox"
              checked={groupTextDeltas}
              onChange={(e) => setGroupTextDeltas(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 accent-cyan-500"
            />
            Agrupar deltas de texto
          </label>
        ) : null}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {activeTab === "timeline" ? (
          runsNewestFirst.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 py-12 text-center">
              <Wrench className="h-6 w-6 text-slate-600" />
              <p className="text-xs font-medium text-slate-300">
                Sin ejecuciones en este hilo todavía
              </p>
              <p className="max-w-xs text-[11px] text-slate-500">
                Aquí verás en vivo los eventos{" "}
                <span className="font-mono text-slate-400">RUN_STARTED</span>,{" "}
                <span className="font-mono text-slate-400">STEP_*</span>,{" "}
                <span className="font-mono text-slate-400">TOOL_CALL_*</span> y{" "}
                <span className="font-mono text-slate-400">STATE_SNAPSHOT</span> con
                latencias exactas.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {runsNewestFirst.map((run, idx) => (
                <RunCard
                  key={run.runId}
                  run={run}
                  recursionLimit={sharedState.recursionLimit}
                  defaultExpanded={idx === 0}
                  groupTextDeltas={groupTextDeltas}
                />
              ))}
            </div>
          )
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-800 bg-[#0E1118] p-2.5">
                <div className="text-[10px] text-slate-500 uppercase">
                  Servidor MCP
                </div>
                <div className="mt-0.5 font-mono text-slate-200">
                  {sharedState.mcpTarget} ({sharedState.mcpEndpoint})
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0E1118] p-2.5">
                <div className="text-[10px] text-slate-500 uppercase">
                  Región & Límite
                </div>
                <div className="mt-0.5 font-mono text-slate-200">
                  {sharedState.region} · max {sharedState.recursionLimit} pasos
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0E1118] p-2.5">
                <div className="text-[10px] text-slate-500 uppercase">
                  Tasas (harpy://rates/latest)
                </div>
                <div className="mt-0.5 font-mono text-slate-200 tabular-nums">
                  {sharedState.rates
                    ? `BCV ${sharedState.rates.bcvUsd ?? "N/D"} · Par ${
                        sharedState.rates.parallelUsd ?? "N/D"
                      }`
                    : "Sin snapshot aún"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[#0E1118] p-2.5">
                <div className="text-[10px] text-slate-500 uppercase">
                  Último Error Tool
                </div>
                <div className="mt-0.5 truncate font-mono text-slate-200">
                  {sharedState.lastToolError
                    ? `${sharedState.lastToolError.toolName}: ${sharedState.lastToolError.message}`
                    : "Ninguno"}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0A0D13]">
              <div className="border-b border-slate-800/80 px-3 py-1.5 font-mono text-[10px] text-slate-400 uppercase">
                Snapshot completo (JSON)
              </div>
              <pre className="max-h-[420px] overflow-auto p-3 font-mono text-[11px] text-slate-300">
                {JSON.stringify(sharedState, null, 2)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
