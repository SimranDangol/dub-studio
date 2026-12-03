import { callGeminiGenerateContent } from "../gemini";
import { providerHttpError } from "../provider-errors";
import type { DubSegmentInput } from "./schema";
import { z } from "zod";

const PROVIDER_TIMEOUT_MS = 8_500;

export type TranscriptSegment = {
  id: string;
  start: number;
  end: number;
  text: string;
};

export type TranscriptResult = {
  segments: TranscriptSegment[];
  mode: "provider" | "demo";
  fallbackReason: string | null;
};

type WhisperPayload = {
  segments?: Array<{ start?: number; end?: number; text?: string }>;
  text?: string;
};

export function parsePcmWavDuration(buffer: ArrayBuffer): number {
  if (buffer.byteLength < 44) {
    throw new Error("Upload a valid 16 kHz mono PCM WAV file.");
  }
  const view = new DataView(buffer);
  const readText = (offset: number, length: number) =>
    String.fromCharCode(...new Uint8Array(buffer, offset, length));
  if (readText(0, 4) !== "RIFF" || readText(8, 4) !== "WAVE") {
    throw new Error("Audio must be a PCM WAV extracted at 16 kHz.");
  }
  const format = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  const dataSize = view.getUint32(40, true);
  if (format !== 1 || channels !== 1 || sampleRate !== 16_000 || bitsPerSample !== 16) {
    throw new Error("Audio must be mono 16 kHz PCM WAV with 16-bit samples.");
  }
  if (dataSize === 0 || dataSize > buffer.byteLength - 44) {
    throw new Error("The WAV file has no audio data or an invalid data length.");
  }
  return dataSize / (sampleRate * channels * (bitsPerSample / 8));
}

export function makeDemoTranscript(duration: number, fallbackReason: string): TranscriptResult {
  const segmentDuration = Math.max(0.001, Math.min(duration, 5));
  return {
    mode: "demo",
    fallbackReason,
    segments: [{
      id: "demo-1",
      start: 0,
      end: Number(segmentDuration.toFixed(3)),
      text: "Demo transcript preview. Configure Groq to transcribe your audio.",
    }],
  };
}

export async function transcribeWithGroq(
  audio: File,
  duration: number,
): Promise<TranscriptSegment[]> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is not configured.");
  }

  const form = new FormData();
  form.append("file", audio, "audio.wav");
  form.append("model", "whisper-large-v3-turbo");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    cache: "no-store",
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw providerHttpError("Groq", "GROQ_API_KEY", response.status);
  }

  const payload = (await response.json()) as WhisperPayload;
  const sourceSegments = payload.segments?.filter((segment) =>
    Number.isFinite(segment.start)
    && Number.isFinite(segment.end)
    && typeof segment.text === "string"
    && segment.text.trim().length > 0,
  ) ?? [];
  if (sourceSegments.length === 0) {
    throw new Error("Groq returned no timestamped transcription segments.");
  }

  const normalized = sourceSegments.map((segment, index) => ({
    id: `segment-${index + 1}`,
    start: Math.max(0, Number(segment.start)),
    end: Math.max(0, Number(segment.end)),
    text: segment.text!.trim(),
  })).sort((a, b) => a.start - b.start);
  const checked = normalized.filter((segment) =>
    segment.start < duration
    && segment.end > segment.start
    && segment.text.length <= 2_000,
  ).map((segment) => ({
    ...segment,
    start: Math.max(0, Math.min(duration, segment.start)),
    end: Math.max(0, Math.min(duration, segment.end)),
  }));
  if (checked.length === 0) {
    throw new Error("Groq returned invalid or out-of-range timestamped segments.");
  }
  return mergeTranscriptSegments(checked);
}

function mergeTranscriptSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  if (segments.length <= 8) {
    return segments;
  }
  const merged: TranscriptSegment[] = [];
  for (let group = 0; group < 8; group += 1) {
    const startIndex = Math.floor((group * segments.length) / 8);
    const endIndex = Math.floor(((group + 1) * segments.length) / 8);
    const items = segments.slice(startIndex, endIndex);
    merged.push({
      id: `segment-${group + 1}`,
      start: items[0].start,
      end: items[items.length - 1].end,
      text: items.map((item) => item.text).join(" "),
    });
  }
  return merged;
}

export function makeDemoAdaptation(segment: DubSegmentInput, language: string): string {
  return `[Demo ${language}] ${segment.text}`;
}

export async function translateSegments(
  segments: DubSegmentInput[],
  targetLanguage: string,
): Promise<string[]> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const segmentBriefs = segments.map((segment) => ({
    id: segment.id,
    seconds: Number((segment.end - segment.start).toFixed(2)),
    maxWords: Math.max(2, Math.floor((segment.end - segment.start) * 2.6)),
    text: segment.text,
  }));
  const prompt = [
    `Translate each segment into ${targetLanguage}.`,
    "Keep each translation natural and concise enough to be spoken within that segment's seconds.",
    "Return only a JSON array with one object per input, preserving every id exactly: [{\"id\":\"...\",\"text\":\"...\"}].",
    "Do not add explanations or change timing.",
    JSON.stringify(segmentBriefs),
  ].join("\n");
  const payload = (await callGeminiGenerateContent(
    apiKey,
    {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
    },
    "Gemini",
  )) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const generated = payload.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? "")
    .join("")
    .trim();
  if (!generated) {
    throw new Error("Gemini returned an empty translation.");
  }

  let translated: Array<{ id: string; text: string }>;
  try {
    translated = z.array(z.object({
      id: z.string(),
      text: z.string().trim().min(1).max(2_000),
    })).parse(JSON.parse(generated));
  } catch {
    throw new Error("Gemini returned translations in an invalid format.");
  }
  if (translated.length !== segments.length
    || translated.some((item, index) => item.id !== segments[index].id)) {
    throw new Error("Gemini returned translations that did not match the input segments.");
  }
  return translated.map((item) => item.text);
}

export async function synthesizeWithElevenLabs(
  text: string,
): Promise<string> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  if (!apiKey || !voiceId) {
    throw new Error("ElevenLabs API key or voice ID is not configured.");
  }

  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_22050_32`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: "eleven_multilingual_v2",
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    const statusError = providerHttpError(
      "ElevenLabs",
      "ELEVENLABS_API_KEY",
      response.status,
    );
    let detailMessage = "";
    try {
      const errorJson = (await response.json()) as {
        detail?: { message?: string } | string;
      };
      if (typeof errorJson.detail === "string") {
        detailMessage = errorJson.detail;
      } else if (typeof errorJson.detail?.message === "string") {
        detailMessage = errorJson.detail.message;
      }
    } catch {
      // Non-JSON error body; fall back to HTTP status error.
    }
    const cleanDetail = detailMessage.trim().slice(0, 180);
    throw new Error(
      cleanDetail
        ? `${statusError.message} Provider detail: ${cleanDetail}`
        : statusError.message,
    );
  }
  if (!response.headers.get("content-type")?.toLowerCase().includes("audio")) {
    throw new Error("ElevenLabs did not return an audio response.");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > 2_000_000) {
    throw new Error("ElevenLabs audio exceeded the response size limit.");
  }
  const audio = await response.arrayBuffer();
  if (audio.byteLength === 0 || audio.byteLength > 2_000_000) {
    throw new Error("ElevenLabs returned empty or oversized audio.");
  }
  return Buffer.from(audio).toString("base64");
}
