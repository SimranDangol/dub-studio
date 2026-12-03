import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AdaptSegmentDurationArgsSchema,
  applyCreativeTool,
  RegenerateSegmentArgsSchema,
  SetMixLevelsArgsSchema,
  ShiftSegmentArgsSchema,
  TimelineSchema,
} from "./tools";

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function createCreativeMcpServer(): McpServer {
  const server = new McpServer(
    { name: "dub-studio", version: "1.0.0" },
    { maxToolInputElements: 2_000 },
  );

  server.registerTool("adapt_segment_duration", {
    title: "Adapt segment duration",
    description: "Change one dub segment's duration while preserving its start time.",
    inputSchema: {
      timeline: TimelineSchema,
      ...AdaptSegmentDurationArgsSchema.shape,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => textResult(applyCreativeTool(input.timeline, {
    name: "adapt_segment_duration",
    arguments: {
      segmentId: input.segmentId,
      targetDurationSeconds: input.targetDurationSeconds,
    },
  })));

  server.registerTool("regenerate_segment", {
    title: "Regenerate segment text",
    description: "Replace the adapted spoken text for one timeline segment.",
    inputSchema: {
      timeline: TimelineSchema,
      ...RegenerateSegmentArgsSchema.shape,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => textResult(applyCreativeTool(input.timeline, {
    name: "regenerate_segment",
    arguments: {
      segmentId: input.segmentId,
      adaptedText: input.adaptedText,
    },
  })));

  server.registerTool("shift_segment", {
    title: "Shift timeline segment",
    description: "Move a timeline segment earlier or later without changing its duration.",
    inputSchema: {
      timeline: TimelineSchema,
      ...ShiftSegmentArgsSchema.shape,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => textResult(applyCreativeTool(input.timeline, {
    name: "shift_segment",
    arguments: {
      segmentId: input.segmentId,
      offsetSeconds: input.offsetSeconds,
    },
  })));

  server.registerTool("set_mix_levels", {
    title: "Set audio mix levels",
    description: "Update original/dubbed levels and auto-ducking for a timeline.",
    inputSchema: {
      timeline: TimelineSchema,
      ...SetMixLevelsArgsSchema.shape,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => textResult(applyCreativeTool(input.timeline, {
    name: "set_mix_levels",
    arguments: {
      originalVolume: input.originalVolume,
      dubbedVolume: input.dubbedVolume,
      autoDuck: input.autoDuck,
    },
  })));

  server.registerTool("evaluate_timeline", {
    title: "Evaluate timeline timing",
    description: "Measure segment duration drift and flag segments outside 15% tolerance.",
    inputSchema: { timeline: TimelineSchema, note: z.string().max(200).optional() },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  }, ({ timeline }) => textResult(applyCreativeTool(timeline, {
    name: "evaluate_timeline",
    arguments: {},
  })));

  return server;
}
