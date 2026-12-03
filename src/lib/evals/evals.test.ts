import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthGet } from "@/app/api/health/route";
import { planTimelineEdit } from "@/lib/agent/planner";
import {
  applyCreativeTool,
  evaluateTimeline,
  type Timeline,
} from "@/lib/agent/tools";
import { synthesizeWithElevenLabs, translateSegments } from "@/lib/dub/providers";
import { computeSegmentPlaybackRate } from "@/lib/media/audio";
import {
  getTelemetrySummary,
  recordTelemetryEvent,
  resetTelemetryForTests,
} from "@/lib/telemetry";

const benchmarkTimeline: Timeline = {
  segments: [
    {
      id: "segment-1",
      start: 0,
      end: 2,
      sourceDuration: 2,
      sourceText: "Welcome to our launch demo.",
      adaptedText: "Bienvenidos a nuestra demostración.",
    },
    {
      id: "segment-2",
      start: 2.5,
      end: 5,
      sourceDuration: 2.5,
      sourceText: "Every voice stays aligned in real time.",
      adaptedText: "Cada voz permanece alineada en tiempo real.",
    },
  ],
  originalVolume: 0.8,
  dubbedVolume: 1,
  autoDuck: true,
};

beforeEach(() => {
  resetTelemetryForTests();
  vi.stubEnv("GEMINI_API_KEY", "");
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("ELEVENLABS_API_KEY", "");
  vi.stubEnv("ELEVENLABS_VOICE_ID", "");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("DUB_UNLOCK_CODE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("dub-studio evaluation suite", () => {
  it("scores green, amber, and red timing drift thresholds and enforces non-overlap", () => {
    const timeline: Timeline = {
      segments: [
        {
          id: "green-seg",
          start: 0,
          end: 2.2,
          sourceDuration: 2,
          sourceText: "One",
          adaptedText: "Uno",
        },
        {
          id: "amber-seg",
          start: 3,
          end: 5.5,
          sourceDuration: 2,
          sourceText: "Two",
          adaptedText: "Dos",
        },
        {
          id: "red-seg",
          start: 6,
          end: 9,
          sourceDuration: 2,
          sourceText: "Three",
          adaptedText: "Tres",
        },
      ],
      originalVolume: 0.8,
      dubbedVolume: 1,
      autoDuck: true,
    };

    const evaluation = evaluateTimeline(timeline);
    expect(evaluation.overlapCount).toBe(0);
    expect(evaluation.withinFifteenPercent).toBe(false);
    expect(evaluation.segments.map((s) => s.status)).toEqual(["green", "amber", "red"]);

    expect(() =>
      applyCreativeTool(timeline, {
        name: "shift_segment",
        arguments: { segmentId: "green-seg", offsetSeconds: 1.5 },
      }),
    ).toThrow(/overlap/i);
  });

  it("routes benchmark natural-language prompts to valid creative tools", async () => {
    const cases = [
      {
        prompt: "make segment 1 shorter",
        expectedTool: "adapt_segment_duration",
        assertTimeline: (next: Timeline) => expect(next.segments[0].end).toBeCloseTo(1.6, 2),
      },
      {
        prompt: "shorten segment 2 by 10%",
        expectedTool: "adapt_segment_duration",
        assertTimeline: (next: Timeline) => expect(next.segments[1].end).toBeCloseTo(4.75, 2),
      },
      {
        prompt: "lower original volume to 25%",
        expectedTool: "set_mix_levels",
        assertTimeline: (next: Timeline) => expect(next.originalVolume).toBeCloseTo(0.25, 2),
      },
      {
        prompt: "turn off auto duck",
        expectedTool: "set_mix_levels",
        assertTimeline: (next: Timeline) => expect(next.autoDuck).toBe(false),
      },
      {
        prompt: "shift segment 2 by +0.4s",
        expectedTool: "shift_segment",
        assertTimeline: (next: Timeline) => {
          expect(next.segments[1].start).toBeCloseTo(2.9, 2);
          expect(next.segments[1].end).toBeCloseTo(5.4, 2);
        },
      },
      {
        prompt: "make segment 1 say 'Hola mundo'",
        expectedTool: "regenerate_segment",
        assertTimeline: (next: Timeline) => expect(next.segments[0].adaptedText).toBe("Hola mundo"),
      },
      {
        prompt: "evaluate timeline",
        expectedTool: "evaluate_timeline",
        assertTimeline: (next: Timeline) => expect(next.segments).toHaveLength(2),
      },
    ];

    for (const item of cases) {
      const plan = await planTimelineEdit(item.prompt, benchmarkTimeline);
      expect(plan.calls).toHaveLength(1);
      expect(plan.calls[0].name).toBe(item.expectedTool);

      const applied = applyCreativeTool(benchmarkTimeline, plan.calls[0]);
      item.assertTimeline(applied.timeline);
      expect(applied.evaluation.overlapCount).toBe(0);
    }
  });

  it("preserves segment IDs in duration-aware translation and bounds audio speedup", async () => {
    vi.stubEnv("GEMINI_API_KEY", "eval-gemini-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify([
                      { id: "s1", text: "Hola." },
                      { id: "s2", text: "Todo sigue en sincronía." },
                    ]),
                  },
                ],
              },
            },
          ],
        }),
      ),
    );

    const translated = await translateSegments(
      [
        { id: "s1", start: 0, end: 1.5, text: "Hello there." },
        { id: "s2", start: 1.8, end: 4.0, text: "Everything stays in sync." },
      ],
      "Spanish",
    );

    expect(translated).toEqual(["Hola.", "Todo sigue en sincronía."]);
    expect(computeSegmentPlaybackRate(1.4, 1.5)).toBe(1);
    expect(computeSegmentPlaybackRate(1.8, 1.5)).toBe(1.2);
    expect(computeSegmentPlaybackRate(4.0, 1.5)).toBe(1.35);
  });

  it("falls back to the next Gemini Flash model when an older model returns 404", async () => {
    vi.stubEnv("GEMINI_API_KEY", "eval-gemini-key");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify([{ id: "s1", text: "Hallo." }]) }],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const translated = await translateSegments(
      [{ id: "s1", start: 0, end: 1.5, text: "Hello." }],
      "German",
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(translated).toEqual(["Hallo."]);
  });

  it("falls back to the next Gemini model when the first attempt times out", async () => {
    vi.stubEnv("GEMINI_API_KEY", "eval-gemini-key");
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
      .mockResolvedValueOnce(
        Response.json({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify([{ id: "s1", text: "Hola." }]) }],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const translated = await translateSegments(
      [{ id: "s1", start: 0, end: 1.5, text: "Hello." }],
      "Spanish",
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(translated).toEqual(["Hola."]);
  });

  it("explains Gemini quota exhaustion after retrying fallback models", async () => {
    vi.stubEnv("GEMINI_API_KEY", "eval-gemini-key");
    vi.stubEnv("GEMINI_MODEL", "");
    const fetchMock = vi.fn(async () => new Response("quota exceeded", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(translateSegments(
      [{ id: "s1", start: 0, end: 1.5, text: "Hello." }],
      "Spanish",
    )).rejects.toThrow(
      "Gemini API quota or rate limit reached (HTTP 429). Check GEMINI_API_KEY quota and billing, or wait before retrying.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("explains ElevenLabs quota exhaustion", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "eval-elevenlabs-key");
    vi.stubEnv("ELEVENLABS_VOICE_ID", "test-voice");
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ detail: "quota exceeded" }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    ));

    await expect(synthesizeWithElevenLabs("Hello.")).rejects.toThrow(
      "ElevenLabs API quota or rate limit reached (HTTP 429). Check ELEVENLABS_API_KEY quota and billing, or wait before retrying.",
    );
  });

  it("records structured telemetry and exposes readiness without leaking secrets", async () => {
    vi.stubEnv("GROQ_API_KEY", "secret-groq-value");
    vi.stubEnv("GEMINI_API_KEY", "secret-gemini-value");

    recordTelemetryEvent({
      event: "transcribe_completed",
      route: "/api/transcribe",
      mode: "provider",
      latencyMs: 120,
      status: 200,
      segmentCount: 2,
    });
    recordTelemetryEvent({
      event: "dub_job_synthesis",
      route: "/api/jobs/[jobId]",
      mode: "mixed",
      latencyMs: 280,
      status: 200,
      charsUsed: 42,
      fallbackReason: "ElevenLabs quota low",
    });

    const summary = getTelemetrySummary();
    expect(summary.totalRequests).toBe(2);
    expect(summary.providerRequests).toBe(1);
    expect(summary.demoOrMixedFallbacks).toBe(1);
    expect(summary.avgLatencyMs).toBe(200);
    expect(summary.charsSynthesized).toBe(42);

    const healthResponse = await healthGet();
    const healthText = await healthResponse.text();
    const health = JSON.parse(healthText);

    expect(health.status).toBe("ok");
    expect(health.providers).toEqual({
      groq: true,
      gemini: true,
      elevenlabs: false,
    });
    expect(health.storage).toBe("memory");
    expect(health.telemetry.totalRequests).toBe(2);
    expect(healthText).not.toContain("secret-groq-value");
    expect(healthText).not.toContain("secret-gemini-value");
  });
});
