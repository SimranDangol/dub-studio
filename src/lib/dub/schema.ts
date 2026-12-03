import { z } from "zod";

export const MAX_CLIP_SECONDS = 45;
export const MAX_SEGMENTS = 8;

export const DubSegmentSchema = z.object({
  id: z.string().trim().min(1).max(80),
  start: z.number().finite().min(0).max(MAX_CLIP_SECONDS),
  end: z.number().finite().gt(0).max(MAX_CLIP_SECONDS),
  text: z.string().trim().min(1).max(2_000),
});

export const DubJobRequestSchema = z.object({
  targetLanguage: z.string().trim().min(2).max(80),
  segments: z.array(DubSegmentSchema).min(1).max(MAX_SEGMENTS),
}).superRefine((request, context) => {
  const ids = new Set<string>();
  const sorted = request.segments
    .map((segment, inputIndex) => ({ segment, inputIndex }))
    .sort((a, b) => a.segment.start - b.segment.start);
  for (const [index, segment] of sorted.entries()) {
    if (ids.has(segment.segment.id)) {
      context.addIssue({
        code: "custom",
        message: "Segment IDs must be unique.",
        path: ["segments", segment.inputIndex, "id"],
      });
    }
    ids.add(segment.segment.id);
    if (segment.segment.end <= segment.segment.start) {
      context.addIssue({
        code: "custom",
        message: "Each segment must end after it starts.",
        path: ["segments", segment.inputIndex, "end"],
      });
    }
    if (index > 0 && segment.segment.start < sorted[index - 1].segment.end) {
      context.addIssue({
        code: "custom",
        message: "Dub segments must not overlap.",
        path: ["segments", segment.inputIndex, "start"],
      });
    }
  }
});

export type DubSegmentInput = z.infer<typeof DubSegmentSchema>;
export type DubJobRequest = z.infer<typeof DubJobRequestSchema>;

export type DubJobSegment = DubSegmentInput & {
  adaptedText: string;
  audioBase64: string | null;
  audioContentType: "audio/mpeg" | null;
  fallbackReason: string | null;
};

export type DubJob = {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  stage: "translation" | "synthesis" | "complete";
  targetLanguage: string;
  sourceSegments: DubSegmentInput[];
  segments: DubJobSegment[];
  nextSegmentIndex: number;
  mode: "provider" | "demo" | "mixed";
  fallbackReason: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
};

export const DubJobSchema: z.ZodType<DubJob> = z.object({
  id: z.string(),
  status: z.enum(["queued", "processing", "completed", "failed"]),
  stage: z.enum(["translation", "synthesis", "complete"]),
  targetLanguage: z.string(),
  sourceSegments: z.array(DubSegmentSchema),
  segments: z.array(
    DubSegmentSchema.extend({
      adaptedText: z.string(),
      audioBase64: z.string().nullable(),
      audioContentType: z.literal("audio/mpeg").nullable(),
      fallbackReason: z.string().nullable(),
    }),
  ),
  nextSegmentIndex: z.number().int().nonnegative(),
  mode: z.enum(["provider", "demo", "mixed"]),
  fallbackReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  error: z.string().nullable(),
});
