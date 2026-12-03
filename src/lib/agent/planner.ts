import { z } from "zod";
import {
  CreativeToolCallSchema,
  type CreativeToolCall,
  type Timeline,
} from "./tools";

const FUNCTION_DECLARATIONS = [
  {
    name: "adapt_segment_duration",
    description: "Change one segment's dubbing duration without changing its start time.",
    parameters: {
      type: "OBJECT",
      properties: {
        segmentId: { type: "STRING", description: "The exact timeline segment ID." },
        targetDurationSeconds: { type: "NUMBER", description: "Requested duration in seconds." },
      },
      required: ["segmentId", "targetDurationSeconds"],
    },
  },
  {
    name: "regenerate_segment",
    description: "Replace one segment's adapted text in the requested style.",
    parameters: {
      type: "OBJECT",
      properties: {
        segmentId: { type: "STRING", description: "The exact timeline segment ID." },
        adaptedText: { type: "STRING", description: "The new spoken text for the segment." },
      },
      required: ["segmentId", "adaptedText"],
    },
  },
  {
    name: "shift_segment",
    description: "Move one segment earlier or later while keeping its duration.",
    parameters: {
      type: "OBJECT",
      properties: {
        segmentId: { type: "STRING", description: "The exact timeline segment ID." },
        offsetSeconds: { type: "NUMBER", description: "Signed time offset in seconds." },
      },
      required: ["segmentId", "offsetSeconds"],
    },
  },
  {
    name: "set_mix_levels",
    description: "Set one or more original/dubbed audio mix controls.",
    parameters: {
      type: "OBJECT",
      properties: {
        originalVolume: { type: "NUMBER", description: "Original track level from 0 to 1." },
        dubbedVolume: { type: "NUMBER", description: "Dub track level from 0 to 1." },
        autoDuck: { type: "BOOLEAN", description: "Whether original audio ducks under speech." },
      },
    },
  },
  {
    name: "evaluate_timeline",
    description: "Measure duration drift for every segment; do not modify the timeline.",
    parameters: { type: "OBJECT", properties: {} },
  },
];

type PlannedEdit = {
  calls: CreativeToolCall[];
  mode: "provider" | "demo";
  fallbackReason: string | null;
};

const GeminiResponseSchema = z.object({
  candidates: z.array(z.object({
    content: z.object({
      parts: z.array(z.object({
        functionCall: z.object({
          name: z.string(),
          args: z.unknown().optional(),
        }).optional(),
      })).optional(),
    }).optional(),
  })).optional(),
});

function demoPlan(prompt: string, timeline: Timeline, reason: string): PlannedEdit {
  const segmentNumber = prompt.match(/\bsegment\s+#?(\d+)\b/i);
  const segmentIndex = segmentNumber ? Number(segmentNumber[1]) - 1 : -1;
  const segment = timeline.segments[segmentIndex];

  if (segment && /\b(shorter|shorten)\b/i.test(prompt)) {
    const percent = prompt.match(/(\d+(?:\.\d+)?)\s*%/);
    const ratio = percent ? Math.max(0.1, 1 - Number(percent[1]) / 100) : 0.8;
    return {
      calls: [{
        name: "adapt_segment_duration",
        arguments: {
          segmentId: segment.id,
          targetDurationSeconds: Math.max(0.05, (segment.end - segment.start) * ratio),
        },
      }],
      mode: "demo",
      fallbackReason: reason,
    };
  }
  if (segment && /\b(longer|lengthen)\b/i.test(prompt)) {
    const percent = prompt.match(/(\d+(?:\.\d+)?)\s*%/);
    const ratio = percent ? 1 + Number(percent[1]) / 100 : 1.2;
    return {
      calls: [{
        name: "adapt_segment_duration",
        arguments: {
          segmentId: segment.id,
          targetDurationSeconds: Math.min(45 - segment.start, (segment.end - segment.start) * ratio),
        },
      }],
      mode: "demo",
      fallbackReason: reason,
    };
  }
  if (segment && /\b(earlier|later|shift|move)\b/i.test(prompt)) {
    const rawMatch = prompt.match(/\bby\s+([+-]?\d+(?:\.\d+)?)\s*(?:s|sec|seconds)?\b/i)?.[1];
    const parsedAmount = rawMatch ? Number(rawMatch) : 0.5;
    const offsetSeconds = /\b(earlier|back)\b/i.test(prompt)
      ? -Math.abs(parsedAmount)
      : parsedAmount;
    return {
      calls: [{ name: "shift_segment", arguments: { segmentId: segment.id, offsetSeconds } }],
      mode: "demo",
      fallbackReason: reason,
    };
  }
  if (segment) {
    const quotedText = prompt.match(/\bsay\s+["']([^"']+)["']/i)?.[1];
    if (quotedText) {
      return {
        calls: [{
          name: "regenerate_segment",
          arguments: { segmentId: segment.id, adaptedText: quotedText },
        }],
        mode: "demo",
        fallbackReason: reason,
      };
    }
  }
  if (segment && /\b(calmer|softer|friendlier|warmer|formal)\b/i.test(prompt)) {
    const style = prompt.match(/\b(calmer|softer|friendlier|warmer|formal)\b/i)?.[1] ?? "revised";
    return {
      calls: [{
        name: "regenerate_segment",
        arguments: {
          segmentId: segment.id,
          adaptedText: `[Demo ${style}] ${segment.adaptedText || segment.sourceText}`,
        },
      }],
      mode: "demo",
      fallbackReason: reason,
    };
  }
  if (/\b(original|dub|dubbed|volume|duck|auto[- ]?duck)\b/i.test(prompt)) {
    const percent = prompt.match(/(\d+(?:\.\d+)?)\s*%/);
    const ratio = percent ? Math.max(0, Math.min(1, Number(percent[1]) / 100)) : undefined;
    const args: {
      originalVolume?: number;
      dubbedVolume?: number;
      autoDuck?: boolean;
    } = {};

    if (/\b(auto[- ]?duck|duck)\b/i.test(prompt)) {
      args.autoDuck = !/\b(off|disable|false|stop)\b/i.test(prompt);
    }
    if (ratio !== undefined) {
      if (/\b(dub|dubbed)\b/i.test(prompt)) {
        args.dubbedVolume = ratio;
      } else {
        args.originalVolume = ratio;
      }
    }
    if (Object.keys(args).length > 0) {
      return {
        calls: [{ name: "set_mix_levels", arguments: args }],
        mode: "demo",
        fallbackReason: reason,
      };
    }
  }
  if (/\b(evaluate|check|review)\b/i.test(prompt)) {
    return {
      calls: [{ name: "evaluate_timeline", arguments: {} }],
      mode: "demo",
      fallbackReason: reason,
    };
  }
  return { calls: [], mode: "demo", fallbackReason: reason };
}

export async function planTimelineEdit(
  prompt: string,
  timeline: Timeline,
): Promise<PlannedEdit> {
  const apiKey = process.env.GEMINI_API_KEY;
  const missingKeyReason = "GEMINI_API_KEY is not configured; deterministic demo planning was used.";
  if (!apiKey) {
    return demoPlan(prompt, timeline, missingKeyReason);
  }

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: [
                "Choose one to three creative timeline tools to carry out the user's edit.",
                "Use only the supplied timeline and exact segment IDs. Never invent IDs.",
                "Preserve segment timing constraints, use evaluate_timeline for analysis, and keep rewritten speech concise.",
                `Timeline: ${JSON.stringify(timeline)}`,
                `User request: ${prompt}`,
              ].join("\n"),
            }],
          }],
          tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
          toolConfig: { functionCallingConfig: { mode: "ANY" } },
          generationConfig: { temperature: 0.2 },
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(6_500),
      },
    );
    if (!response.ok) {
      throw new Error(`Gemini agent request failed (${response.status}).`);
    }

    const payload = GeminiResponseSchema.parse(await response.json());
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    const functionCalls = parts.flatMap((part) => part.functionCall ? [part.functionCall] : []);
    if (functionCalls.length < 1 || functionCalls.length > 3) {
      throw new Error("Gemini did not return one to three supported tool calls.");
    }
    const calls = functionCalls.map((functionCall) =>
      CreativeToolCallSchema.parse({
        name: functionCall.name,
        arguments: functionCall.args ?? {},
      }),
    );
    return { calls, mode: "provider", fallbackReason: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Gemini agent planning failed.";
    return demoPlan(prompt, timeline, reason);
  }
}
