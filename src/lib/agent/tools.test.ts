import { describe, expect, it } from "vitest";
import { applyCreativeTool, evaluateTimeline, type Timeline } from "./tools";

const initialTimeline: Timeline = {
  segments: [
    {
      id: "segment-1",
      start: 0,
      end: 2,
      sourceDuration: 2,
      sourceText: "Hello there.",
      adaptedText: "Hola.",
    },
    {
      id: "segment-2",
      start: 2.5,
      end: 4.5,
      sourceDuration: 2,
      sourceText: "How are you?",
      adaptedText: "¿Cómo estás?",
    },
  ],
  originalVolume: 0.8,
  dubbedVolume: 1,
  autoDuck: true,
};

describe("creative timeline tools", () => {
  it("adapts a segment duration and reports drift", () => {
    const result = applyCreativeTool(initialTimeline, {
      name: "adapt_segment_duration",
      arguments: { segmentId: "segment-1", targetDurationSeconds: 1.5 },
    });

    expect(result.timeline.segments[0].end).toBe(1.5);
    expect(result.evaluation.segments[0]).toMatchObject({
      driftPercent: 25,
      status: "amber",
    });
  });

  it("rejects a shift that would overlap a neighboring segment", () => {
    expect(() => applyCreativeTool(initialTimeline, {
      name: "shift_segment",
      arguments: { segmentId: "segment-1", offsetSeconds: 1 },
    })).toThrow(/overlap/i);
  });

  it("updates mix controls without mutating the source timeline", () => {
    const result = applyCreativeTool(initialTimeline, {
      name: "set_mix_levels",
      arguments: { originalVolume: 0.4, autoDuck: false },
    });

    expect(result.timeline).toMatchObject({ originalVolume: 0.4, dubbedVolume: 1, autoDuck: false });
    expect(initialTimeline).toMatchObject({ originalVolume: 0.8, autoDuck: true });
  });

  it("evaluates zero-overlap timelines within the timing tolerance", () => {
    expect(evaluateTimeline(initialTimeline)).toMatchObject({
      segmentCount: 2,
      overlapCount: 0,
      withinFifteenPercent: true,
    });
  });
});
