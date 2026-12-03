import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createDubJob } from "../../app/api/jobs/dub/route";
import { GET as pollDubJob } from "../../app/api/jobs/[jobId]/route";
import { POST as advanceDubJob } from "../../app/api/jobs/[jobId]/route";
import { POST as transcribe } from "../../app/api/transcribe/route";
import { encodePcm16Wav } from "../media/audio";

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("ELEVENLABS_API_KEY", "");
  vi.stubEnv("ELEVENLABS_VOICE_ID", "");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("DUB_UNLOCK_CODE", "");
  vi.stubGlobal("fetch", vi.fn(() => {
    throw new Error("Provider should not be called in demo mode.");
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("dub API routes", () => {
  it("accepts extracted WAV and labels the no-key transcript as a demo", async () => {
    const wav = encodePcm16Wav([new Float32Array(16_000)], 16_000);
    const form = new FormData();
    form.append("audio", wav, "clip.wav");

    const response = await transcribe(new Request("http://localhost/api/transcribe", {
      method: "POST",
      body: form,
      headers: { "x-forwarded-for": "198.51.100.87" },
    }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      mode: "demo",
      duration: 1,
      remaining: 9,
      fallbackReason: expect.stringContaining("GROQ_API_KEY"),
    });
    expect(body.segments).toHaveLength(1);
  });

  it("rejects clips longer than 45 seconds with a clear trim instruction", async () => {
    const wav = encodePcm16Wav([new Float32Array(16_000 * 46)], 16_000);
    const form = new FormData();
    form.append("audio", wav, "long-clip.wav");

    const response = await transcribe(new Request("http://localhost/api/transcribe", {
      method: "POST",
      body: form,
      headers: { "x-forwarded-for": "198.51.100.89" },
    }));
    const body = await response.json();

    expect(response.status).toBe(413);
    expect(body.error).toContain("46.0 seconds");
    expect(body.error).toContain("maximum is 45 seconds");
    expect(body.error).toContain("Trim the video and try again");
  });

  it("shows a clear Groq quota message when transcription falls back", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-groq-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 429 })));

    const wav = encodePcm16Wav([new Float32Array(16_000)], 16_000);
    const form = new FormData();
    form.append("audio", wav, "clip.wav");
    const response = await transcribe(new Request("http://localhost/api/transcribe", {
      method: "POST",
      body: form,
      headers: { "x-forwarded-for": "198.51.100.90" },
    }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.mode).toBe("demo");
    expect(body.fallbackReason).toContain("Groq API quota or rate limit reached (HTTP 429)");
    expect(body.fallbackReason).toContain("GROQ_API_KEY");
  });

  it("creates and advances a polled dubbing job with explicit demo output", async () => {
    const created = await createDubJob(new Request("http://localhost/api/jobs/dub", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.88",
      },
      body: JSON.stringify({
        targetLanguage: "Spanish",
        segments: [{ id: "one", start: 0, end: 2, text: "Hello there." }],
      }),
    }));
    const createdBody = await created.json();
    const pollRequest = new Request(`http://localhost/api/jobs/${createdBody.jobId}`);
    const initialStatus = await pollDubJob(pollRequest, {
      params: Promise.resolve({ jobId: createdBody.jobId }),
    });
    const initialJob = await initialStatus.json();
    const advanced = await advanceDubJob(new Request(`http://localhost/api/jobs/${createdBody.jobId}`, {
      method: "POST",
    }), {
      params: Promise.resolve({ jobId: createdBody.jobId }),
    });
    const advancedJob = await advanced.json();
    const polled = await pollDubJob(pollRequest, {
      params: Promise.resolve({ jobId: createdBody.jobId }),
    });
    const job = await polled.json();

    expect(created.status).toBe(202);
    expect(initialJob.status).toBe("queued");
    expect(advancedJob.status).toBe("completed");
    expect(job).toMatchObject({
      status: "completed",
      mode: "demo",
      progress: { completed: 1, total: 1 },
    });
    expect(job.segments[0]).toMatchObject({
      adaptedText: "[Demo Spanish] Hello there.",
      audioBase64: null,
    });
  });

  it("requires the configured unlock code", async () => {
    vi.stubEnv("DUB_UNLOCK_CODE", "private-code");
    const response = await createDubJob(new Request("http://localhost/api/jobs/dub", {
      method: "POST",
      body: "{}",
    }));

    expect(response.status).toBe(401);
  });
});
