import { afterEach, describe, expect, it, vi } from "vitest";
import { planTimelineEdit } from "./planner";
import type { Timeline } from "./tools";

const timeline: Timeline = {
  segments: [{
    id: "segment-1",
    start: 0,
    end: 5,
    sourceDuration: 5,
    sourceText: "Hello there.",
    adaptedText: "Hola.",
  }],
  originalVolume: 0.8,
  dubbedVolume: 1,
  autoDuck: true,
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("creative agent planner", () => {
  it("validates Gemini function calls against the registered tool schemas", async () => {
    vi.stubEnv("GEMINI_API_KEY", "unit-test-key");
    const fetchMock = vi.fn(async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            functionCall: {
              name: "adapt_segment_duration",
              args: { segmentId: "segment-1", targetDurationSeconds: 4 },
            },
          }],
        },
      }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const plan = await planTimelineEdit("make segment 1 shorter", timeline);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(plan).toMatchObject({
      mode: "provider",
      fallbackReason: null,
      calls: [{
        name: "adapt_segment_duration",
        arguments: { segmentId: "segment-1", targetDurationSeconds: 4 },
      }],
    });
  });

  it("uses a deterministic, labeled demo edit when Gemini is not configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn(() => {
      throw new Error("Gemini must not be called without a key.");
    }));

    const plan = await planTimelineEdit("make segment 1 shorter", timeline);

    expect(plan.mode).toBe("demo");
    expect(plan.calls[0]).toMatchObject({
      name: "adapt_segment_duration",
      arguments: { segmentId: "segment-1", targetDurationSeconds: 4 },
    });
    expect(plan.fallbackReason).toMatch(/GEMINI_API_KEY/);
  });
});
