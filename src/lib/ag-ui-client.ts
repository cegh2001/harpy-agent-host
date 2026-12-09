import { EventType, type AGUIEvent, type RunAgentInput } from "@ag-ui/core";

export interface ParsedSseResult {
  events: AGUIEvent[];
  remainder: string;
}

/**
 * Incrementally parses Server-Sent Events (`data: <json>\n\n`) from a rolling
 * text buffer, keeping any incomplete trailing frame in `remainder`.
 */
export function parseSseChunkBuffer(buffer: string): ParsedSseResult {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const events: AGUIEvent[] = [];

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const rawJson = dataLines.join("\n").trim();
    if (!rawJson || rawJson === "[DONE]") continue;

    try {
      const parsed = JSON.parse(rawJson) as AGUIEvent;
      if (parsed && typeof parsed === "object" && "type" in parsed) {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed SSE comment/heartbeat payloads rather than aborting the stream.
    }
  }

  return { events, remainder };
}

export function isToolResultError(event: AGUIEvent): boolean {
  if (event.type !== EventType.TOOL_CALL_RESULT) return false;
  if (event.metadata && event.metadata.isError === true) {
    return true;
  }

  if (typeof event.content !== "string") return false;
  try {
    const parsed = JSON.parse(event.content) as {
      isError?: unknown;
      error?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return false;
    if (parsed.isError === true) return true;
    const errorCode =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error && typeof parsed.error === "object" && "code" in parsed.error
          ? (parsed.error as { code?: unknown }).code
          : undefined;
    return (
      errorCode === "PRODUCT_SLUG_NOT_FOUND" ||
      errorCode === "NO_MATCHING_PRODUCTS"
    );
  } catch {
    return false;
  }
}

export interface StreamAgUiTurnParams {
  input: RunAgentInput;
  signal?: AbortSignal;
  endpoint?: string;
  onEvent: (event: AGUIEvent) => void;
}

export async function streamAgUiTurn({
  input,
  signal,
  endpoint = "/api/agent",
  onEvent,
}: StreamAgUiTurnParams): Promise<void> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok) {
    let errorDetail = `HTTP ${response.status}`;
    try {
      const text = await response.text();
      if (text.trim()) errorDetail = `${errorDetail}: ${text}`;
    } catch {
      // Ignore body read failure.
    }
    throw new Error(`AG-UI endpoint error (${errorDetail})`);
  }

  if (!response.body) {
    throw new Error("AG-UI response stream body is empty.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const { events, remainder } = parseSseChunkBuffer(buffer);
      buffer = remainder;

      for (const event of events) {
        onEvent(event);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const { events } = parseSseChunkBuffer(`${buffer}\n\n`);
      for (const event of events) {
        onEvent(event);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
