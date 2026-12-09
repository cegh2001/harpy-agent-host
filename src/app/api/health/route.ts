import { NextResponse } from "next/server";
import { getAgentConfig } from "@/agent/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const config = getAgentConfig();

  return NextResponse.json({
    status: "ok",
    defaultMcpTarget: config.defaultMcpTarget,
    mcpEndpoints: {
      go: config.mcpGoUrl,
      ts: config.mcpTsUrl,
    },
    recursionLimit: config.recursionLimit,
    model: config.geminiModel,
    hasGeminiKey: Boolean(config.geminiApiKey),
  });
}
