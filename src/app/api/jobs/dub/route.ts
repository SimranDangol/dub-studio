import { checkUnlockCode, clientIp, consumeCredit } from "@/lib/dub/guard";
import { createDubJob } from "@/lib/dub/jobs";
import { saveDubJob } from "@/lib/dub/storage";
import { ZodError } from "zod";

export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  if (!checkUnlockCode(request)) {
    return Response.json({ error: "A valid unlock code is required." }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  let job;
  try {
    job = createDubJob(payload);
  } catch (error) {
    if (error instanceof ZodError) {
      return Response.json(
        { error: "Invalid dubbing job.", details: error.issues },
        { status: 400 },
      );
    }
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid dubbing job." },
      { status: 400 },
    );
  }

  let allowance: Awaited<ReturnType<typeof consumeCredit>>;
  try {
    allowance = await consumeCredit(clientIp(request), "dub");
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_rate_limit_error",
      action: "dub",
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json(
      { error: "Rate limiting is temporarily unavailable. Please try again." },
      { status: 503 },
    );
  }
  if (!allowance.allowed) {
    return Response.json(
      { error: "Free dubbing limit reached for this hour.", remaining: 0 },
      { status: 429, headers: { "Retry-After": String(allowance.retryAfterSeconds) } },
    );
  }

  try {
    await saveDubJob(job);
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_job_storage_error",
      jobId: job.id,
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json(
      { error: "Could not store the dubbing job. Please try again." },
      { status: 503 },
    );
  }

  return Response.json(
    {
      jobId: job.id,
      status: job.status,
      pollUrl: `/api/jobs/${job.id}`,
      advanceUrl: `/api/jobs/${job.id}`,
      remaining: allowance.remaining,
      storage: process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
        ? "redis"
        : "memory",
    },
    { status: 202 },
  );
}
