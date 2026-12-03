import { z } from "zod";

export const MAX_TIMELINE_SEGMENTS = 8;
export const MAX_HISTORY_ENTRIES = 20;

export const TimelineSegmentSchema = z.object({
  id: z.string().trim().min(1).max(80),
  start: z.number().finite().min(0).max(45),
  end: z.number().finite().gt(0).max(45),
  sourceDuration: z.number().finite().gt(0).max(45),
  sourceText: z.string().trim().min(1).max(2_000),
  adaptedText: z.string().trim().max(2_000),
});

export const TimelineSchema = z.object({
  segments: z.array(TimelineSegmentSchema).min(1).max(MAX_TIMELINE_SEGMENTS),
  originalVolume: z.number().finite().min(0).max(1),
  dubbedVolume: z.number().finite().min(0).max(1),
  autoDuck: z.boolean(),
}).superRefine((timeline, context) => {
  const ids = new Set<string>();
  const sorted = timeline.segments
    .map((segment, inputIndex) => ({ segment, inputIndex }))
    .sort((a, b) => a.segment.start - b.segment.start);
  for (const [index, item] of sorted.entries()) {
    if (ids.has(item.segment.id)) {
      context.addIssue({
        code: "custom",
        message: "Timeline segment IDs must be unique.",
        path: ["segments", item.inputIndex, "id"],
      });
    }
    ids.add(item.segment.id);
    if (item.segment.end <= item.segment.start) {
      context.addIssue({
        code: "custom",
        message: "Timeline segments must end after they start.",
        path: ["segments", item.inputIndex, "end"],
      });
    }
    if (index > 0 && item.segment.start < sorted[index - 1].segment.end) {
      context.addIssue({
        code: "custom",
        message: "Timeline segments must not overlap.",
        path: ["segments", item.inputIndex, "start"],
      });
    }
  }
});

export const AdaptSegmentDurationArgsSchema = z.object({
  segmentId: z.string().min(1).max(80),
  targetDurationSeconds: z.number().finite().gt(0).max(45),
});

export const RegenerateSegmentArgsSchema = z.object({
  segmentId: z.string().min(1).max(80),
  adaptedText: z.string().trim().min(1).max(2_000),
});

export const ShiftSegmentArgsSchema = z.object({
  segmentId: z.string().min(1).max(80),
  offsetSeconds: z.number().finite().min(-45).max(45),
});

export const SetMixLevelsArgsSchema = z.object({
  originalVolume: z.number().finite().min(0).max(1).optional(),
  dubbedVolume: z.number().finite().min(0).max(1).optional(),
  autoDuck: z.boolean().optional(),
}).refine((levels) =>
  levels.originalVolume !== undefined
  || levels.dubbedVolume !== undefined
  || levels.autoDuck !== undefined,
{ message: "Provide at least one mix level to update." });

export const CreativeToolCallSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("adapt_segment_duration"),
    arguments: AdaptSegmentDurationArgsSchema,
  }),
  z.object({
    name: z.literal("regenerate_segment"),
    arguments: RegenerateSegmentArgsSchema,
  }),
  z.object({
    name: z.literal("shift_segment"),
    arguments: ShiftSegmentArgsSchema,
  }),
  z.object({
    name: z.literal("set_mix_levels"),
    arguments: SetMixLevelsArgsSchema,
  }),
  z.object({
    name: z.literal("evaluate_timeline"),
    arguments: z.object({}),
  }),
]);

export const TimelineHistorySchema = z.object({
  undo: z.array(TimelineSchema).max(MAX_HISTORY_ENTRIES).default([]),
  redo: z.array(TimelineSchema).max(MAX_HISTORY_ENTRIES).default([]),
});

export const AgentRequestSchema = z.object({
  action: z.enum(["edit", "undo", "redo"]).default("edit"),
  prompt: z.string().trim().max(500).optional(),
  timeline: TimelineSchema,
  history: TimelineHistorySchema.default({ undo: [], redo: [] }),
});

export type Timeline = z.infer<typeof TimelineSchema>;
export type TimelineHistory = z.infer<typeof TimelineHistorySchema>;
export type CreativeToolCall = z.infer<typeof CreativeToolCallSchema>;

export type TimelineEvaluation = {
  segmentCount: number;
  overlapCount: 0;
  withinFifteenPercent: boolean;
  segments: Array<{
    id: string;
    sourceDuration: number;
    dubDuration: number;
    driftPercent: number;
    status: "green" | "amber" | "red";
  }>;
};

function findSegmentIndex(timeline: Timeline, segmentId: string): number {
  const index = timeline.segments.findIndex((segment) => segment.id === segmentId);
  if (index < 0) {
    throw new Error(`Segment "${segmentId}" was not found.`);
  }
  return index;
}

export function evaluateTimeline(timeline: Timeline): TimelineEvaluation {
  const segments = timeline.segments.map((segment) => {
    const dubDuration = segment.end - segment.start;
    const driftPercent = Math.abs(dubDuration - segment.sourceDuration)
      / segment.sourceDuration * 100;
    return {
      id: segment.id,
      sourceDuration: segment.sourceDuration,
      dubDuration: Number(dubDuration.toFixed(3)),
      driftPercent: Number(driftPercent.toFixed(1)),
      status: driftPercent <= 15 ? "green" as const : driftPercent <= 30 ? "amber" as const : "red" as const,
    };
  });
  return {
    segmentCount: segments.length,
    overlapCount: 0,
    withinFifteenPercent: segments.every((segment) => segment.status === "green"),
    segments,
  };
}

export function applyCreativeTool(
  inputTimeline: Timeline,
  inputCall: CreativeToolCall,
): { timeline: Timeline; evaluation: TimelineEvaluation } {
  const timeline = TimelineSchema.parse(inputTimeline);
  const call = CreativeToolCallSchema.parse(inputCall);
  let next = timeline;

  switch (call.name) {
    case "adapt_segment_duration": {
      const index = findSegmentIndex(timeline, call.arguments.segmentId);
      next = {
        ...timeline,
        segments: timeline.segments.map((item, itemIndex) =>
          itemIndex === index
            ? {
              ...item,
              end: Number((item.start + call.arguments.targetDurationSeconds).toFixed(3)),
            }
            : item,
        ),
      };
      break;
    }
    case "regenerate_segment": {
      const index = findSegmentIndex(timeline, call.arguments.segmentId);
      next = {
        ...timeline,
        segments: timeline.segments.map((item, itemIndex) =>
          itemIndex === index ? { ...item, adaptedText: call.arguments.adaptedText } : item,
        ),
      };
      break;
    }
    case "shift_segment": {
      const index = findSegmentIndex(timeline, call.arguments.segmentId);
      next = {
        ...timeline,
        segments: timeline.segments.map((item, itemIndex) =>
          itemIndex === index
            ? {
              ...item,
              start: Number((item.start + call.arguments.offsetSeconds).toFixed(3)),
              end: Number((item.end + call.arguments.offsetSeconds).toFixed(3)),
            }
            : item,
        ),
      };
      break;
    }
    case "set_mix_levels":
      next = {
        ...timeline,
        originalVolume: call.arguments.originalVolume ?? timeline.originalVolume,
        dubbedVolume: call.arguments.dubbedVolume ?? timeline.dubbedVolume,
        autoDuck: call.arguments.autoDuck ?? timeline.autoDuck,
      };
      break;
    case "evaluate_timeline":
      break;
  }

  const validatedTimeline = TimelineSchema.parse(next);
  return { timeline: validatedTimeline, evaluation: evaluateTimeline(validatedTimeline) };
}
