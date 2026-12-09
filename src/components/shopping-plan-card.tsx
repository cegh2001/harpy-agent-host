"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Layers,
  ShoppingBag,
  Sparkles,
  Store,
} from "lucide-react";

interface SplitPickView {
  canonicalSlug: string;
  canonicalName: string;
  quantity: number;
  baseUnit: string;
  retailerName: string;
  rawTitle?: string;
  unitPriceUsdBcv?: number;
  lineTotalUsdBcv: number;
  lineTotalVes?: number;
}

interface SingleStoreView {
  retailerName: string;
  region?: string;
  coveredCount?: number;
  requestedAvailableCount?: number;
  isCompleteBasket?: boolean;
  totalUsdBcv: number;
  totalVes?: number;
}

interface ParsedShoppingPlan {
  region?: string;
  resolvedItemsCount: number;
  unmatchedQueries: string[];
  unavailableSlugs: string[];
  bestSingleStore: SingleStoreView | null;
  splitPlan: {
    totalUsdBcv: number;
    totalVes?: number;
    retailersUsedCount: number;
    picks: SplitPickView[];
  } | null;
  savingsUsd: number | null;
  savingsPct: number | null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function parseShoppingPlan(raw: Record<string, unknown>): ParsedShoppingPlan | null {
  const region = asString(raw.region);
  const resolvedItems = Array.isArray(raw.resolvedItems) ? raw.resolvedItems : [];
  const unmatchedItems = Array.isArray(raw.unmatchedItems) ? raw.unmatchedItems : [];
  const unavailableSlugs = Array.isArray(raw.unavailableSlugs)
    ? raw.unavailableSlugs.filter((s): s is string => typeof s === "string")
    : [];

  const unmatchedQueries = unmatchedItems
    .map((item) =>
      item && typeof item === "object" && "queryOrSlug" in item
        ? asString((item as { queryOrSlug?: unknown }).queryOrSlug)
        : undefined
    )
    .filter((q): q is string => Boolean(q));

  let bestSingleStore: SingleStoreView | null = null;
  if (Array.isArray(raw.singleStoreRanking) && raw.singleStoreRanking.length > 0) {
    const top = raw.singleStoreRanking[0] as Record<string, unknown>;
    const retailerName = asString(top.retailerName);
    const totalUsdBcv = asNumber(top.totalUsdBcv);
    if (retailerName && totalUsdBcv !== null) {
      bestSingleStore = {
        retailerName,
        region: asString(top.region),
        coveredCount: asNumber(top.coveredCount) ?? undefined,
        requestedAvailableCount: asNumber(top.requestedAvailableCount) ?? undefined,
        isCompleteBasket:
          typeof top.isCompleteBasket === "boolean" ? top.isCompleteBasket : undefined,
        totalUsdBcv,
        totalVes: asNumber(top.totalVes) ?? undefined,
      };
    }
  } else if (raw.bestSingleStore && typeof raw.bestSingleStore === "object") {
    const single = raw.bestSingleStore as Record<string, unknown>;
    const retailerName = asString(single.retailerName);
    const totalUsdBcv = asNumber(single.totalUsdBcv ?? single.totalUsd);
    if (retailerName && totalUsdBcv !== null) {
      bestSingleStore = {
        retailerName,
        totalUsdBcv,
        totalVes: asNumber(single.totalVes) ?? undefined,
      };
    }
  }

  let splitPlan: ParsedShoppingPlan["splitPlan"] = null;
  if (raw.splitPlan && typeof raw.splitPlan === "object") {
    const sp = raw.splitPlan as Record<string, unknown>;
    const totalUsdBcv = asNumber(sp.totalUsdBcv);
    const picksRaw = Array.isArray(sp.picks) ? sp.picks : [];
    const picks: SplitPickView[] = [];
    for (const entry of picksRaw) {
      if (!entry || typeof entry !== "object") continue;
      const p = entry as Record<string, unknown>;
      const lineTotalUsdBcv = asNumber(p.lineTotalUsdBcv);
      const retailerName = asString(p.retailerName);
      const canonicalName = asString(p.canonicalName) ?? asString(p.canonicalSlug);
      if (lineTotalUsdBcv === null || !retailerName || !canonicalName) continue;
      picks.push({
        canonicalSlug: asString(p.canonicalSlug) ?? canonicalName,
        canonicalName,
        quantity: asNumber(p.quantity) ?? 1,
        baseUnit: asString(p.baseUnit) ?? "u",
        retailerName,
        rawTitle: asString(p.rawTitle),
        unitPriceUsdBcv: asNumber(p.unitPriceUsdBcv) ?? undefined,
        lineTotalUsdBcv,
        lineTotalVes: asNumber(p.lineTotalVes) ?? undefined,
      });
    }

    const retailersUsed = Array.isArray(sp.retailersUsed) ? sp.retailersUsed : [];
    if (totalUsdBcv !== null || picks.length > 0) {
      splitPlan = {
        totalUsdBcv:
          totalUsdBcv ?? picks.reduce((sum, item) => sum + item.lineTotalUsdBcv, 0),
        totalVes: asNumber(sp.totalVes) ?? undefined,
        retailersUsedCount: retailersUsed.length,
        picks,
      };
    }
  }

  if (!bestSingleStore && !splitPlan) {
    return null;
  }

  return {
    region,
    resolvedItemsCount: resolvedItems.length,
    unmatchedQueries,
    unavailableSlugs,
    bestSingleStore,
    splitPlan,
    savingsUsd: asNumber(raw.savingsVsBestSingleStoreUsdBcv),
    savingsPct: asNumber(raw.savingsVsBestSingleStorePct),
  };
}

function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function formatVes(value: number | undefined): string | null {
  if (value === undefined) return null;
  return `${value.toLocaleString("es-VE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} Bs`;
}

export function ShoppingPlanCard({
  plan,
}: {
  plan: Record<string, unknown> | null;
}) {
  const [expanded, setExpanded] = useState(true);

  if (!plan) return null;
  const parsed = parseShoppingPlan(plan);

  return (
    <section
      aria-label="Comparativa de compra desde STATE_SNAPSHOT"
      className="rounded-xl border border-emerald-500/25 bg-[#12161E]/95 shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-emerald-400" />
          <h3 className="text-xs font-semibold tracking-wide text-slate-100 uppercase">
            Plan óptimo de compra
          </h3>
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            STATE_SNAPSHOT · find_best_places_to_buy
          </span>
          {parsed?.region ? (
            <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              {parsed.region}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          {expanded ? (
            <>
              <ChevronDown className="h-3.5 w-3.5" />
              Ocultar
            </>
          ) : (
            <>
              <ChevronRight className="h-3.5 w-3.5" />
              Ver detalle
            </>
          )}
        </button>
      </header>

      {expanded ? (
        parsed ? (
          <div className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {parsed.bestSingleStore ? (
                <div className="rounded-lg border border-slate-800 bg-[#0D1017] p-3">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-300">
                      <Store className="h-3.5 w-3.5 text-cyan-400" />
                      Mejor tienda única
                    </span>
                    {parsed.bestSingleStore.coveredCount !== undefined &&
                    parsed.bestSingleStore.requestedAvailableCount !== undefined ? (
                      <span className="font-mono text-[10px] text-slate-400">
                        {parsed.bestSingleStore.coveredCount}/
                        {parsed.bestSingleStore.requestedAvailableCount} ítems
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-sm font-semibold text-slate-100">
                    {parsed.bestSingleStore.retailerName}
                  </p>
                  <div className="mt-1 flex items-baseline gap-2 font-mono">
                    <span className="text-lg font-semibold text-cyan-300 tabular-nums">
                      {formatUsd(parsed.bestSingleStore.totalUsdBcv)}
                    </span>
                    {formatVes(parsed.bestSingleStore.totalVes) ? (
                      <span className="text-xs text-slate-400 tabular-nums">
                        {formatVes(parsed.bestSingleStore.totalVes)}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {parsed.splitPlan ? (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-3">
                  <div className="flex items-center justify-between text-[11px] text-emerald-300/90">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Layers className="h-3.5 w-3.5 text-emerald-400" />
                      Split óptimo ({parsed.splitPlan.retailersUsedCount || "multi"} cadenas)
                    </span>
                    {parsed.savingsPct !== null && parsed.savingsPct > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300 tabular-nums">
                        <Sparkles className="h-2.5 w-2.5" />
                        -{parsed.savingsPct.toFixed(1)}% (
                        {parsed.savingsUsd !== null ? formatUsd(parsed.savingsUsd) : ""})
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2 flex items-baseline gap-2 font-mono">
                    <span className="text-lg font-semibold text-emerald-300 tabular-nums">
                      {formatUsd(parsed.splitPlan.totalUsdBcv)}
                    </span>
                    {formatVes(parsed.splitPlan.totalVes) ? (
                      <span className="text-xs text-slate-400 tabular-nums">
                        {formatVes(parsed.splitPlan.totalVes)}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            {parsed.splitPlan && parsed.splitPlan.picks.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-slate-800/90">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-[#0D1017] text-[10px] tracking-wider text-slate-400 uppercase">
                    <tr>
                      <th className="px-3 py-2">Producto</th>
                      <th className="px-3 py-2">Tienda</th>
                      <th className="px-3 py-2 text-right">Cant.</th>
                      <th className="px-3 py-2 text-right">Total BCV</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 bg-[#10141C]">
                    {parsed.splitPlan.picks.map((pick) => (
                      <tr key={`${pick.canonicalSlug}-${pick.retailerName}`}>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-200">
                            {pick.canonicalName}
                          </div>
                          {pick.rawTitle ? (
                            <div className="max-w-[260px] truncate text-[11px] text-slate-400">
                              {pick.rawTitle}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-emerald-300">
                          {pick.retailerName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-300 tabular-nums">
                          {pick.quantity} {pick.baseUnit}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-medium text-slate-100 tabular-nums">
                          {formatUsd(pick.lineTotalUsdBcv)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {parsed.unmatchedQueries.length > 0 || parsed.unavailableSlugs.length > 0 ? (
              <div className="flex flex-wrap gap-2 text-[11px] text-amber-300">
                {parsed.unmatchedQueries.length > 0 ? (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5">
                    Sin coincidencia: {parsed.unmatchedQueries.join(", ")}
                  </span>
                ) : null}
                {parsed.unavailableSlugs.length > 0 ? (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5">
                    Sin stock: {parsed.unavailableSlugs.join(", ")}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <pre className="max-h-60 overflow-auto p-3 font-mono text-[11px] text-slate-300">
            {JSON.stringify(plan, null, 2)}
          </pre>
        )
      ) : null}
    </section>
  );
}
