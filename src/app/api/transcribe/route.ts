import { checkUnlockCode, clientIp, consumeCredit } from "@/lib/dub/guard";
import {
  makeDemoTranscript,
  parsePcmWavDuration,
  transcribeWithGroq,
  type TranscriptResult,
} from "@/lib/dub/providers";
import { MAX_CLIP_SECONDS } from "@/lib/dub/schema";
import { recordTelemetryEvent } from "@/lib/telemetry";

export const maxDuration = 30;

const MAX_UPLOAD_BYTES = 1_500_000;
const MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 64_000;

function failure(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = Date.now();
  if (!checkUnlockCode(request)) {
    return failure("A valid unlock code is required.", 401);
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BYTES) {
    return failure("Audio exceeds the 1.5 MB upload limit.", 413);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return failure("Send audio as multipart form data in the 'audio' field.", 400);
  }
  const audio = formData.get("audio");
  if (!(audio instanceof File)) {
    return failure("Choose a WAV audio file in the 'audio' field.", 400);
  }
  if (audio.size > MAX_UPLOAD_BYTES) {
    return failure("Audio exceeds the 1.5 MB upload limit.", 413);
  }

  let duration: number;
  try {
    duration = parsePcmWavDuration(await audio.arrayBuffer());
  } catch (error) {
    return failure(error instanceof Error ? error.message : "Invalid WAV file.", 400);
  }
  if (duration > MAX_CLIP_SECONDS) {
    return failure(
      `Clip is ${duration.toFixed(1)} seconds long. The maximum is ${MAX_CLIP_SECONDS} seconds. Trim the video and try again.`,
      413,
    );
  }

  let allowance: Awaited<ReturnType<typeof consumeCredit>>;
  try {
    allowance = await consumeCredit(clientIp(request), "transcribe");
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_rate_limit_error",
      action: "transcribe",
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return failure("Rate limiting is temporarily unavailable. Please try again.", 503);
  }
  if (!allowance.allowed) {
    return Response.json(
      { error: "Free transcription limit reached for this hour.", remaining: 0 },
      { status: 429, headers: { "Retry-After": String(allowance.retryAfterSeconds) } },
    );
  }

  let result: TranscriptResult;
  if (!process.env.GROQ_API_KEY) {
    result = makeDemoTranscript(duration, "GROQ_API_KEY is not configured.");
  } else {
    try {
      result = {
        segments: await transcribeWithGroq(audio, duration),
        mode: "provider",
        fallbackReason: null,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Groq transcription failed.";
      console.error(JSON.stringify({ event: "dub_provider_fallback", provider: "groq", reason }));
      result = makeDemoTranscript(duration, reason);
    }
  }

  recordTelemetryEvent({
    event: "transcribe_completed",
    route: "/api/transcribe",
    mode: result.mode,
    latencyMs: Date.now() - startedAt,
    status: 200,
    segmentCount: result.segments.length,
    fallbackReason: result.fallbackReason,
  });

  return Response.json({
    ...result,
    duration,
    remaining: allowance.remaining,
  });
}
