import { advanceDubJob, failDubJob } from "@/lib/dub/jobs";
import { checkUnlockCode } from "@/lib/dub/guard";
import {
  acquireDubJobLock,
  loadDubJob,
  releaseDubJobLock,
  saveDubJob,
} from "@/lib/dub/storage";
import type { DubJob } from "@/lib/dub/schema";
import { recordTelemetryEvent } from "@/lib/telemetry";

export const maxDuration = 30;

function publicJob(job: Awaited<ReturnType<typeof loadDubJob>>) {
  if (!job) {
    return null;
  }
  return {
    jobId: job.id,
    status: job.status,
    stage: job.stage,
    targetLanguage: job.targetLanguage,
    segments: job.segments,
    progress: {
      completed: job.nextSegmentIndex,
      total: job.sourceSegments.length,
    },
    mode: job.mode,
    fallbackReason: job.fallbackReason,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    pollAfterMs: job.status === "completed" || job.status === "failed" ? null : 1_000,
  };
}

function jobResponse(job: DubJob): Response {
  return Response.json(publicJob(job), { headers: { "Cache-Control": "no-store" } });
}

async function getJobId(
  context: { params: Promise<{ jobId: string }> },
): Promise<string | null> {
  const { jobId } = await context.params;
  return /^[0-9a-f-]{36}$/i.test(jobId) ? jobId : null;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const jobId = await getJobId(context);
  if (!jobId) {
    return Response.json({ error: "Dubbing job not found." }, { status: 404 });
  }

  let job: DubJob | null;
  try {
    job = await loadDubJob(jobId);
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_job_storage_error",
      jobId,
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json({ error: "Could not load the dubbing job." }, { status: 503 });
  }
  if (!job) {
    return Response.json({ error: "Dubbing job not found or expired." }, { status: 404 });
  }
  return jobResponse(job);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const startedAt = Date.now();
  if (!checkUnlockCode(request)) {
    return Response.json({ error: "A valid unlock code is required." }, { status: 401 });
  }
  const jobId = await getJobId(context);
  if (!jobId) {
    return Response.json({ error: "Dubbing job not found." }, { status: 404 });
  }

  let job: DubJob | null;
  try {
    job = await loadDubJob(jobId);
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_job_storage_error",
      jobId,
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json({ error: "Could not load the dubbing job." }, { status: 503 });
  }
  if (!job) {
    return Response.json({ error: "Dubbing job not found or expired." }, { status: 404 });
  }
  if (job.status === "completed" || job.status === "failed") {
    return jobResponse(job);
  }

  let lock: string | null;
  try {
    lock = await acquireDubJobLock(jobId);
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_job_lock_error",
      jobId,
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json({ error: "Could not advance the dubbing job." }, { status: 503 });
  }
  if (!lock) {
    return jobResponse(job);
  }

  try {
    const latestJob = await loadDubJob(jobId);
    if (!latestJob) {
      return Response.json({ error: "Dubbing job not found or expired." }, { status: 404 });
    }
    if (latestJob.status !== "completed" && latestJob.status !== "failed") {
      try {
        job = await advanceDubJob(latestJob);
        const synthesizedSegment = latestJob.stage === "synthesis"
          ? job.segments[latestJob.nextSegmentIndex]
          : undefined;
        const charsUsed = synthesizedSegment?.audioBase64
          ? synthesizedSegment.adaptedText.length
          : 0;
        recordTelemetryEvent({
          event: `dub_job_${latestJob.stage}`,
          route: "/api/jobs/[jobId]",
          mode: job.mode,
          latencyMs: Date.now() - startedAt,
          status: 200,
          charsUsed,
          segmentCount: job.segments.length || job.sourceSegments.length,
          fallbackReason: job.fallbackReason,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Dubbing job could not continue.";
        recordTelemetryEvent({
          event: "dub_job_failed",
          route: "/api/jobs/[jobId]",
          mode: latestJob.mode,
          latencyMs: Date.now() - startedAt,
          status: 500,
          fallbackReason: reason,
        });
        job = failDubJob(latestJob, reason);
        await saveDubJob(job);
      }
    } else {
      job = latestJob;
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: "dub_job_storage_error",
      jobId,
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return Response.json({ error: "Could not advance the dubbing job." }, { status: 503 });
  } finally {
    try {
      await releaseDubJobLock(jobId, lock);
    } catch (error) {
      console.error(JSON.stringify({
        event: "dub_job_lock_release_error",
        jobId,
        error: error instanceof Error ? error.message : "Unknown storage error",
      }));
    }
  }

  return jobResponse(job);
}
