import { EventType } from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";
import { NextRequest, NextResponse } from "next/server";
import {
  createAgUiSseResponse,
  resolveRunOptions,
  RunAgentRequestSchema,
} from "@/agent/ag-ui-bridge";
import { getAgentConfig, resolveMcpEndpoint } from "@/agent/config";
import { buildHarpyGraph, createGeminiModel } from "@/agent/graph";
import { openMcpSession } from "@/agent/mcp-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function singleErrorSseResponse(
  code: string,
  message: string,
  acceptHeader: string | undefined,
  status = 200
): Response {
  const encoder = new EventEncoder({
    accept: acceptHeader || "text/event-stream",
  });
  const payload = encoder.encode({
    type: EventType.RUN_ERROR,
    timestamp: Date.now(),
    code,
    message,
  });

  return new Response(payload, {
    status,
    headers: {
      "Content-Type": encoder.getContentType(),
      "Cache-Control": "no-cache, no-transform",
    },
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const acceptHeader = request.headers.get("accept") ?? undefined;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const parsed = RunAgentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "INVALID_AG_UI_INPUT",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 }
    );
  }

  const config = getAgentConfig();
  const { mcpTarget, region } = resolveRunOptions(
    parsed.data,
    config.defaultMcpTarget
  );
  const mcpEndpoint = resolveMcpEndpoint(mcpTarget, config);

  let model: ReturnType<typeof createGeminiModel>;
  try {
    model = createGeminiModel(config);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Gemini model initialization failed.";
    return singleErrorSseResponse("MISSING_GEMINI_API_KEY", message, acceptHeader);
  }

  let mcpSession: Awaited<ReturnType<typeof openMcpSession>>;
  try {
    mcpSession = await openMcpSession(mcpTarget, config);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return singleErrorSseResponse(
      "MCP_CONNECTION_ERROR",
      `Could not connect to MCP server '${mcpTarget}' at ${mcpEndpoint}: ${detail}`,
      acceptHeader
    );
  }

  const graph = buildHarpyGraph({
    model,
    tools: mcpSession.tools,
    readRates: mcpSession.readRates,
  });

  return createAgUiSseResponse(
    {
      graph,
      input: parsed.data,
      mcpTarget,
      mcpEndpoint,
      region,
      recursionLimit: config.recursionLimit,
      acceptHeader,
      signal: request.signal,
    },
    () => mcpSession.close()
  );
}
