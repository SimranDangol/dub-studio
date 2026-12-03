import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodePcm16Wav } from "../media/audio";
import { consumeCredit } from "./guard";
import { advanceDubJob, createDubJob } from "./jobs";
import { makeDemoTranscript, parsePcmWavDuration } from "./providers";

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("ELEVENLABS_API_KEY", "");
  vi.stubEnv("ELEVENLABS_VOICE_ID", "");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("DUB_UNLOCK_CODE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("dub pipeline guards", () => {
  it("accepts only mono 16 kHz PCM and measures WAV duration", async () => {
    const valid = encodePcm16Wav([new Float32Array(16_000)], 16_000);
    const stereo = encodePcm16Wav(
      [new Float32Array(16_000), new Float32Array(16_000)],
      16_000,
    );

    expect(parsePcmWavDuration(await valid.arrayBuffer())).toBe(1);
    const invalid = await stereo.arrayBuffer();
    expect(() => parsePcmWavDuration(invalid))
      .toThrow(/mono 16 kHz PCM WAV/i);
  });

  it("caps dubbing at eight unique, non-overlapping segments within 45 seconds", () => {
    const validSegment = (id: string, start: number, end: number) => ({
      id,
      start,
      end,
      text: "Hello there.",
    });

    expect(() => createDubJob({
      targetLanguage: "Spanish",
      segments: [validSegment("one", 0, 3), validSegment("two", 2, 4)],
    })).toThrow(/overlap/i);

    expect(() => createDubJob({
      targetLanguage: "Spanish",
      segments: [validSegment("one", 0, 1), validSegment("one", 2, 3)],
    })).toThrow(/unique/i);

    expect(() => createDubJob({
      targetLanguage: "Spanish",
      segments: [validSegment("late", 44, 46)],
    })).toThrow();

    expect(() => createDubJob({
      targetLanguage: "Spanish",
      segments: Array.from({ length: 9 }, (_, index) =>
        validSegment(`segment-${index}`, index * 2, index * 2 + 1),
      ),
    })).toThrow();
  });

  it("enforces five dubbing jobs per IP within the rate window", async () => {
    const ipKey = `test-client-${randomUUID()}`;
    const attempts = await Promise.all(
      Array.from({ length: 6 }, () => consumeCredit(ipKey, "dub")),
    );

    expect(attempts.slice(0, 5).every((attempt) => attempt.allowed)).toBe(true);
    expect(attempts[5]).toMatchObject({ allowed: false, remaining: 0 });
  });

  it("completes without provider keys using clearly labeled demo output", async () => {
    const job = createDubJob({
      targetLanguage: "Spanish",
      segments: [{ id: "one", start: 0, end: 2, text: "Hello there." }],
    });

    const completed = await advanceDubJob(job);

    expect(completed.status).toBe("completed");
    expect(completed.mode).toBe("demo");
    expect(completed.segments[0].adaptedText).toBe("[Demo Spanish] Hello there.");
    expect(completed.segments[0].audioBase64).toBeNull();
    expect(completed.fallbackReason).toMatch(/GEMINI_API_KEY/);
  });

  it("keeps a non-zero demo transcript time range for very short WAVs", () => {
    expect(makeDemoTranscript(0.00006, "demo").segments[0].end).toBeGreaterThan(0);
  });
});
