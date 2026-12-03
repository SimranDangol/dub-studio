import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as agentPost } from "../../app/api/agent/route";
import { GET as mcpGet, POST as mcpPost } from "../../app/api/mcp/route";
import type { Timeline } from "./tools";

const timeline: Timeline = {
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

beforeEach(() => {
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

describe("creative agent API", () => {
  it("applies a demo edit and supports undo and redo snapshots", async () => {
    const edit = await agentPost(new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.91" },
      body: JSON.stringify({ prompt: "make segment 1 shorter", timeline }),
    }));
    const editResult = await edit.json();
    expect(editResult.timeline.segments[0].end).toBe(1.6);
    expect(editResult.mode).toBe("demo");
    expect(editResult.history.undo).toHaveLength(1);

    const undo = await agentPost(new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "undo",
        timeline: editResult.timeline,
        history: editResult.history,
      }),
    }));
    const undoResult = await undo.json();
    expect(undoResult.timeline.segments[0].end).toBe(2);
    expect(undoResult.history.redo).toHaveLength(1);

    const redo = await agentPost(new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "redo",
        timeline: undoResult.timeline,
        history: undoResult.history,
      }),
    }));
    const redoResult = await redo.json();
    expect(redoResult.timeline.segments[0].end).toBe(1.6);
  });

  it("returns an MCP tools/list response with the five creative tools", async () => {
    const response = await mcpPost(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-forwarded-for": "198.51.100.92",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
      "adapt_segment_duration",
      "evaluate_timeline",
      "regenerate_segment",
      "set_mix_levels",
      "shift_segment",
    ]);

    const toolCall = await mcpPost(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-forwarded-for": "198.51.100.92",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "set_mix_levels",
          arguments: { timeline, originalVolume: 0.35 },
        },
      }),
    }));
    const toolResult = await toolCall.json();
    const output = JSON.parse(toolResult.result.content[0].text);
    expect(output.timeline.originalVolume).toBe(0.35);
  });

  it("rejects MCP GET requests and malformed timeline edits", async () => {
    const getResponse = mcpGet();
    expect(getResponse.status).toBe(405);

    const response = await agentPost(new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "make segment 1 shorter",
        timeline: { ...timeline, segments: [] },
      }),
    }));
    expect(response.status).toBe(400);
  });

  it("re-synthesizes segment audio with ElevenLabs when regenerate_segment changes text", async () => {
    vi.stubEnv("ELEVENLABS_API_KEY", "unit-test-el-key");
    vi.stubEnv("ELEVENLABS_VOICE_ID", "JBFqnCBsd6RMkjVDRZzb");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      })),
    );

    const response = await agentPost(new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.93" },
      body: JSON.stringify({ prompt: "make segment 1 say 'Hallo Welt'", timeline }),
    }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.timeline.segments[0].adaptedText).toBe("Hallo Welt");
    expect(body.regeneratedAudio["segment-1"]).toMatchObject({
      audioContentType: "audio/mpeg",
      fallbackReason: null,
    });
    expect(typeof body.regeneratedAudio["segment-1"].audioBase64).toBe("string");
  });
});
