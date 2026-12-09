"use client";

import { useState, type KeyboardEvent } from "react";
import {
  AlertTriangle,
  Bot,
  Loader2,
  Send,
  Square,
  User,
  Wrench,
} from "lucide-react";
import type { McpTarget } from "@/agent/config";
import type { WorkbenchThread } from "@/lib/workbench-state";
import { ShoppingPlanCard } from "./shopping-plan-card";

const QUICK_EVAL_PROMPTS = [
  {
    label: "Lista en La Guaira",
    prompt:
      "¿Dónde me sale más barato comprar harina PAN, arroz y aceite en La Guaira?",
  },
  {
    label: "Comparar en Caracas",
    prompt: "Compara precios de pollo entero en Caracas",
  },
  {
    label: "Test autocorrección (isError)",
    prompt: "Compara precios del slug inexistente-producto-xyz",
  },
  {
    label: "Resumen y anomalías",
    prompt: "Dame un resumen del mercado de hoy y las anomalías detectadas",
  },
] as const;

export interface ChatPanelProps {
  thread: WorkbenchThread;
  mcpTarget: McpTarget;
  hasGeminiKey: boolean | null;
  isStreaming: boolean;
  onSendMessage: (content: string) => void;
  onStopStream: () => void;
}

export function ChatPanel({
  thread,
  mcpTarget,
  hasGeminiKey,
  isStreaming,
  onSendMessage,
  onStopStream,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");

  const latestRun = thread.runs.at(-1);
  const activeStep = thread.sharedState.activeStep;
  const stepCount = thread.sharedState.stepCount;
  const recursionLimit = thread.sharedState.recursionLimit;

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    onSendMessage(trimmed);
    setDraft("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  return (
    <section className="flex min-h-0 flex-col rounded-xl border border-slate-800/90 bg-[#10131A]/90 shadow-[0_14px_40px_rgba(0,0,0,0.35)]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Asistente de Compras
          </h2>
          <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] text-slate-300">
            AG-UI Stream
          </span>
        </div>

        {isStreaming ? (
          <div className="flex items-center gap-2 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-200">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
            <span className="font-mono text-[11px] tabular-nums">
              Paso {stepCount}/{recursionLimit}
              {activeStep ? ` · ${activeStep}` : ""} ·{" "}
              {mcpTarget === "go" ? "Go :3003" : "TS :3002"}
            </span>
          </div>
        ) : latestRun?.status === "error" ? (
          <div className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 font-mono text-[11px] text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            {latestRun.errorCode ?? "RUN_ERROR"}
          </div>
        ) : null}
      </header>

      {hasGeminiKey === false ? (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <span className="font-semibold">Falta GEMINI_API_KEY en el host:</span>{" "}
            configura <code className="font-mono">GEMINI_API_KEY</code> en{" "}
            <code className="font-mono">harpy-agent-host/.env.local</code> para ejecutar
            turnos en vivo contra Gemini.
          </div>
        </div>
      ) : null}

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {thread.messages.length === 0 ? (
          <div className="flex h-full flex-col justify-center gap-4 py-6">
            <div className="max-w-lg space-y-1.5">
              <p className="text-sm font-medium text-slate-200">
                Consultá precios, armá listas de compra o probá recuperación ante errores.
              </p>
              <p className="text-xs leading-relaxed text-slate-400">
                Cada mensaje dispara un turno de{" "}
                <span className="font-mono text-slate-300">LangGraph.js</span> con límite
                de <span className="font-mono text-slate-300">recursionLimit={recursionLimit}</span>{" "}
                y transmite eventos estándar{" "}
                <span className="font-mono text-slate-300">@ag-ui/core</span> al inspector
                en tiempo real.
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {QUICK_EVAL_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={isStreaming}
                  onClick={() => onSendMessage(item.prompt)}
                  className="group rounded-lg border border-slate-800 bg-[#151923] p-3 text-left transition hover:border-emerald-500/40 hover:bg-[#191F2B] disabled:opacity-50"
                >
                  <div className="text-xs font-semibold text-emerald-300 group-hover:text-emerald-200">
                    {item.label}
                  </div>
                  <div className="mt-1 line-clamp-2 text-xs text-slate-400">
                    {item.prompt}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {thread.messages.map((msg) => {
              const linkedRun = msg.runId
                ? thread.runs.find((r) => r.runId === msg.runId)
                : undefined;

              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="flex justify-end gap-2.5">
                    <div className="max-w-[82%] rounded-2xl rounded-tr-sm border border-slate-700/80 bg-[#1B2230] px-4 py-2.5 text-sm leading-relaxed text-slate-100">
                      {msg.content}
                    </div>
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-slate-300">
                      <User className="h-3.5 w-3.5" />
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10 text-emerald-300">
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    {linkedRun && linkedRun.toolCalls.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {linkedRun.toolCalls.map((tc) => (
                          <span
                            key={tc.toolCallId}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                              tc.isError
                                ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                                : "border-slate-700/80 bg-[#151A24] text-slate-300"
                            }`}
                          >
                            <Wrench className="h-3 w-3" />
                            <span>{tc.toolCallName}</span>
                            <span className="text-slate-500">
                              ({linkedRun.mcpTarget === "go" ? "Go" : "TS"})
                            </span>
                            {tc.durationMs !== undefined ? (
                              <span className="text-slate-400 tabular-nums">
                                {tc.durationMs}ms
                              </span>
                            ) : null}
                            {tc.isError ? (
                              <span className="rounded bg-rose-500/20 px-1 text-[10px] font-semibold text-rose-200">
                                isError → retry
                              </span>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <div className="whitespace-pre-wrap rounded-2xl rounded-tl-sm border border-slate-800 bg-[#141821] px-4 py-3 text-sm leading-relaxed text-slate-100">
                      {msg.content || (msg.isStreaming ? "..." : "")}
                    </div>
                  </div>
                </div>
              );
            })}

            {latestRun?.status === "error" && latestRun.errorMessage ? (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-950/25 px-3 py-2.5 text-xs text-rose-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <div>
                  <div className="font-mono font-semibold text-rose-300">
                    {latestRun.errorCode ?? "RUN_ERROR"}
                  </div>
                  <p className="mt-0.5 text-rose-200/90">{latestRun.errorMessage}</p>
                </div>
              </div>
            ) : null}

            <ShoppingPlanCard plan={thread.sharedState.lastShoppingPlan} />
          </>
        )}
      </div>

      <footer className="border-t border-slate-800/80 bg-[#0D1017]/80 p-3">
        {thread.messages.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {QUICK_EVAL_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                disabled={isStreaming}
                onClick={() => onSendMessage(item.prompt)}
                className="rounded-md border border-slate-800 bg-[#151923] px-2 py-1 text-[11px] text-slate-300 transition hover:border-slate-700 hover:text-white disabled:opacity-40"
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isStreaming}
            rows={2}
            placeholder="Escribe tu consulta de compras o evaluación (Enter para enviar)..."
            className="min-h-[46px] flex-1 resize-none rounded-lg border border-slate-700/80 bg-[#141821] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none disabled:opacity-60"
          />
          {isStreaming ? (
            <button
              type="button"
              onClick={onStopStream}
              className="inline-flex h-[46px] items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Detener
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!draft.trim()}
              className="inline-flex h-[46px] items-center gap-1.5 rounded-lg bg-emerald-500 px-4 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              <Send className="h-3.5 w-3.5" />
              Enviar
            </button>
          )}
        </div>
      </footer>
    </section>
  );
}
