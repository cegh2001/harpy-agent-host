# Harpy Agent Host

Decoupled agent orchestrator and live [AG-UI](https://ag-ui.com) trace inspector for **Harpy Radar**, built with Next.js App Router, **LangGraph.js**, and **`@langchain/mcp-adapters`**.

Keeping this host in a separate repository guarantees that shopping-optimization and pricing logic stay inside `harpy-radar`, while tool discovery, LLM orchestration, thread memory, and UI telemetry live cleanly here.

## Architecture

```text
React 2-Column UI  <─── AG-UI (SSE) ───>  POST /api/agent (LangGraph.js)  <─── MCP (Streamable HTTP) ───>  harpy-mcp-go (:3003/mcp)
                                                                                                      └── harpy-mcp-ts (:3002/mcp)
```

- **MCP Client (`src/agent/mcp-client.ts`)**: Connects over Streamable HTTP (`transport: "http"`) via `@langchain/mcp-adapters`, supporting instant switching between `harpy-mcp-go` (`:3003/mcp`) and `harpy-mcp-ts` (`:3002/mcp`). Loads all read-only tools and reads `harpy://rates/latest`.
- **LangGraph StateGraph (`src/agent/graph.ts`)**: Explicit 3-node workflow (`load_context` -> `agent` <-> `tools`) with `MemorySaver` per `threadId` and bounded `recursionLimit: 8` for safe self-correction retries when an MCP tool returns `isError: true`.
- **AG-UI SSE Bridge (`src/agent/ag-ui-bridge.ts`)**: Translates LangGraph `streamEvents` (`v2`) into standard `@ag-ui/core` events (`RUN_STARTED`, `STEP_*`, `STATE_SNAPSHOT`, `TOOL_CALL_*`, `TEXT_MESSAGE_*`, `RUN_FINISHED`, `RUN_ERROR`) encoded with `@ag-ui/encoder`.
- **2-Column UI (`src/components/`)**:
  - **Left column**: Streaming chat, state-driven `ShoppingPlanCard` rendered directly from `STATE_SNAPSHOT.lastShoppingPlan`, and `isError` retry badges.
  - **Right column**: Thread/turn AG-UI Trace Inspector with step meter (`X/8`), collapsible raw event JSON, `STATE_SNAPSHOT` tab, and trace export (`harpy-trace-<threadId>.json`).

## Setup

1. Install dependencies:

```bash
pnpm install
```

2. Configure environment variables (see `.env.example`):

```bash
cp .env.example .env.local
```

Required / optional variables:
- `GEMINI_API_KEY` — Google Gemini API key (required for live LLM turns)
- `GEMINI_MODEL` — Default: `gemini-2.5-flash`
- `MCP_GO_URL` — Default: `http://127.0.0.1:3003/mcp`
- `MCP_TS_URL` — Default: `http://127.0.0.1:3002/mcp`
- `DEFAULT_MCP_TARGET` — `go` or `ts` (default: `go`)
- `LANGGRAPH_RECURSION_LIMIT` — Bounded step limit (default: `8`)

3. Run in development on port `3004`:

```bash
pnpm dev
```

## Verification

```bash
pnpm test       # Vitest suite (LangGraph -> AG-UI bridge & UI reducer)
pnpm typecheck  # TypeScript check
pnpm build      # Production Next.js build
```
