import { checkUnlockCode, clientIp, consumeCredit } from "@/lib/dub/guard";
import { synthesizeWithElevenLabs } from "@/lib/dub/providers";
import { planTimelineEdit } from "@/lib/agent/planner";
import {
  AgentRequestSchema,
  applyCreativeTool,
  evaluateTimeline,
  MAX_HISTORY_ENTRIES,
  type TimelineHistory,
} from "@/lib/agent/tools";
import { recordTelemetryEvent } from "@/lib/telemetry";
import { ZodError } from "zod";

export const maxDuration = 30;

const MAX_REQUEST_BYTES = 1_000_000;

function failure(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = Date.now();
  if (!checkUnlockCode(request)) {
    return failure("A valid unlock code is required.", 401);
  }
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return failure("Agent request exceeds the 1 MB limit.", 413);
  }

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return failure("Request body must be valid JSON.", 400);
  }

  const parsed = AgentRequestSchema.safeParse(input);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid agent request.", details: parsed.error.issues },
      { status: 400 },
    );
  }
  const { action, prompt, timeline, history } = parsed.data;

  if (action === "undo" || action === "redo") {
    const sourceStack = action === "undo" ? history.undo : history.redo;
    if (sourceStack.length === 0) {
      return failure(action === "undo" ? "Nothing to undo." : "Nothing to redo.", 409);
    }

    const restoredTimeline = sourceStack[sourceStack.length - 1];
    const nextHistory: TimelineHistory = action === "undo"
      ? {
        undo: sourceStack.slice(0, -1),
        redo: [...history.redo, timeline].slice(-MAX_HISTORY_ENTRIES),
      }
      : {
        undo: [...history.undo, timeline].slice(-MAX_HISTORY_ENTRIES),
        redo: sourceStack.slice(0, -1),
      };
    return Response.json({
      timeline: restoredTimeline,
      history: nextHistory,
      toolCalls: [],
      evaluation: evaluateTimeline(restoredTimeline),
      mode: "local",
      summary: action === "undo" ? "Restored the previous timeline snapshot." : "Restored the next timeline snapshot.",
    });
  }

  if (!prompt) {
    return failure("A natural-language prompt is required for an edit.", 400);
  }

  let allowance: Awaited<ReturnType<typeof consumeCredit>>;
  try {
    allowance = await consumeCredit(clientIp(request), "agent");
  } catch (error) {
    console.error(JSON.stringify({
      event: "creative_agent_rate_limit_error",
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return failure("Agent rate limiting is temporarily unavailable.", 503);
  }
  if (!allowance.allowed) {
    return Response.json(
      { error: "Free creative-agent limit reached for this hour.", remaining: 0 },
      { status: 429, headers: { "Retry-After": String(allowance.retryAfterSeconds) } },
    );
  }

  const plan = await planTimelineEdit(prompt, timeline);
  let nextTimeline = timeline;
  const toolResults: Array<ReturnType<typeof applyCreativeTool>> = [];
  try {
    for (const call of plan.calls) {
      const result = applyCreativeTool(nextTimeline, call);
      nextTimeline = result.timeline;
      toolResults.push(result);
    }
  } catch (error) {
    if (error instanceof ZodError || error instanceof Error) {
      return Response.json(
        { error: `The planned timeline edit was rejected: ${error.message}` },
        { status: 422 },
      );
    }
    return failure("The planned timeline edit was rejected.", 422);
  }

  const changed = plan.calls.some((call) => call.name !== "evaluate_timeline");
  const nextHistory: TimelineHistory = changed
    ? {
      undo: [...history.undo, timeline].slice(-MAX_HISTORY_ENTRIES),
      redo: [],
    }
    : history;

  const regeneratedAudio: Record<string, {
    audioBase64: string | null;
    audioContentType: "audio/mpeg" | null;
    fallbackReason: string | null;
  }> = {};
  let charsUsed = 0;

  const regeneratedIds = Array.from(new Set(
    plan.calls
      .filter((call) => call.name === "regenerate_segment")
      .map((call) => call.arguments.segmentId),
  ));

  if (regeneratedIds.length > 0 && process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID) {
    for (const segmentId of regeneratedIds) {
      const updatedSegment = nextTimeline.segments.find((item) => item.id === segmentId);
      const previousSegment = timeline.segments.find((item) => item.id === segmentId);
      if (!updatedSegment || updatedSegment.adaptedText === previousSegment?.adaptedText) {
        continue;
      }
      try {
        const audioBase64 = await synthesizeWithElevenLabs(updatedSegment.adaptedText);
        charsUsed += updatedSegment.adaptedText.length;
        regeneratedAudio[segmentId] = {
          audioBase64,
          audioContentType: "audio/mpeg",
          fallbackReason: null,
        };
      } catch (error) {
        regeneratedAudio[segmentId] = {
          audioBase64: null,
          audioContentType: null,
          fallbackReason: error instanceof Error ? error.message : "Text-to-speech synthesis failed.",
        };
      }
    }
  }

  const evaluation = evaluateTimeline(nextTimeline);
  recordTelemetryEvent({
    event: "creative_agent_edit",
    route: "/api/agent",
    mode: plan.mode,
    latencyMs: Date.now() - startedAt,
    status: 200,
    charsUsed,
    segmentCount: nextTimeline.segments.length,
    withinFifteenPercent: evaluation.withinFifteenPercent,
    fallbackReason: plan.fallbackReason,
  });

  return Response.json({
    timeline: nextTimeline,
    history: nextHistory,
    toolCalls: plan.calls,
    results: toolResults,
    regeneratedAudio,
    evaluation,
    mode: plan.mode,
    fallbackReason: plan.fallbackReason,
    remaining: allowance.remaining,
    summary: plan.calls.length > 0
      ? `Applied ${plan.calls.length} validated timeline tool${plan.calls.length === 1 ? "" : "s"}.`
      : "No supported timeline edit was inferred; the timeline was left unchanged.",
  });
}
