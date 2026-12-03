import { randomUUID } from "node:crypto";
import {
  makeDemoAdaptation,
  synthesizeWithElevenLabs,
  translateSegments,
} from "./providers";
import {
  DubJobRequestSchema,
  type DubJob,
  type DubJobRequest,
  type DubJobSegment,
} from "./schema";
import { saveDubJob } from "./storage";

function now(): string {
  return new Date().toISOString();
}

export function createDubJob(input: unknown): DubJob {
  const request: DubJobRequest = DubJobRequestSchema.parse(input);
  const sorted = [...request.segments].sort((a, b) => a.start - b.start);

  const timestamp = now();
  return {
    id: randomUUID(),
    status: "queued",
    stage: "translation",
    targetLanguage: request.targetLanguage,
    sourceSegments: sorted,
    segments: [],
    nextSegmentIndex: 0,
    mode: "provider",
    fallbackReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    error: null,
  };
}

function update(job: DubJob, patch: Partial<DubJob>): DubJob {
  return { ...job, ...patch, updatedAt: now() };
}

function fallbackSegments(
  job: DubJob,
  reason: string,
): DubJobSegment[] {
  return job.sourceSegments.map((segment) => ({
    ...segment,
    adaptedText: makeDemoAdaptation(segment, job.targetLanguage),
    audioBase64: null,
    audioContentType: null,
    fallbackReason: reason,
  }));
}

export async function advanceDubJob(job: DubJob): Promise<DubJob> {
  if (job.status === "completed" || job.status === "failed") {
    return job;
  }

  const processing = update(job, { status: "processing" });
  if (processing.stage === "translation") {
    let translated: string[];
    try {
      translated = await translateSegments(processing.sourceSegments, processing.targetLanguage);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Translation provider failed.";
      const demo = update(processing, {
        status: "completed",
        stage: "complete",
        mode: "demo",
        fallbackReason: reason,
        segments: fallbackSegments(processing, reason),
        nextSegmentIndex: processing.sourceSegments.length,
      });
      await saveDubJob(demo);
      return demo;
    }

    const translatedSegments: DubJobSegment[] = processing.sourceSegments.map((segment, index) => ({
      ...segment,
      adaptedText: translated[index],
      audioBase64: null,
      audioContentType: null,
      fallbackReason: null,
    }));
    if (!process.env.ELEVENLABS_API_KEY || !process.env.ELEVENLABS_VOICE_ID) {
      const reason = "ElevenLabs is not configured; translated text is available without generated audio.";
      const demo = update(processing, {
        status: "completed",
        stage: "complete",
        mode: "mixed",
        fallbackReason: reason,
        nextSegmentIndex: translatedSegments.length,
        segments: translatedSegments.map((segment) => ({
          ...segment,
          fallbackReason: "ElevenLabs is not configured.",
        })),
      });
      await saveDubJob(demo);
      return demo;
    }

    const next = update(processing, {
      stage: "synthesis",
      segments: translatedSegments,
      nextSegmentIndex: 0,
      mode: "provider",
    });
    await saveDubJob(next);
    return next;
  }

  if (processing.stage === "synthesis") {
    const index = processing.nextSegmentIndex;
    if (index >= processing.segments.length) {
      const complete = update(processing, { status: "completed", stage: "complete" });
      await saveDubJob(complete);
      return complete;
    }

    const segments = [...processing.segments];
    try {
      segments[index] = {
        ...segments[index],
        audioBase64: await synthesizeWithElevenLabs(segments[index].adaptedText),
        audioContentType: "audio/mpeg",
        fallbackReason: null,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Text-to-speech provider failed.";
      segments[index] = { ...segments[index], fallbackReason: reason };
    }

    const nextIndex = index + 1;
    const firstFallback = segments.find((segment) => segment.fallbackReason !== null);
    const hasFallback = Boolean(firstFallback);
    const complete = nextIndex >= segments.length;
    const next = update(processing, {
      status: complete ? "completed" : "processing",
      stage: complete ? "complete" : "synthesis",
      nextSegmentIndex: nextIndex,
      segments,
      mode: hasFallback ? "mixed" : "provider",
      fallbackReason: firstFallback?.fallbackReason
        ? `One or more segments used demo fallback: ${firstFallback.fallbackReason}`
        : null,
    });
    await saveDubJob(next);
    return next;
  }

  const complete = update(processing, { status: "completed", stage: "complete" });
  await saveDubJob(complete);
  return complete;
}

export function failDubJob(job: DubJob, reason: string): DubJob {
  return update(job, { status: "failed", error: reason, stage: "complete" });
}
