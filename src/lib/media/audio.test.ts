import { describe, expect, it } from "vitest";
import {
  computeSegmentPlaybackRate,
  decodeBase64ToArrayBuffer,
  encodePcm16Wav,
  EXTRACTION_SAMPLE_RATE,
} from "./audio";
import { clearStudioDraft, loadStudioDraft, saveStudioDraft } from "./draft-storage";

describe("encodePcm16Wav", () => {
  it("writes a mono 16 kHz PCM WAV header and payload", async () => {
    const wav = encodePcm16Wav([new Float32Array([0, 0.5, -0.5])], EXTRACTION_SAMPLE_RATE);
    const bytes = await wav.arrayBuffer();
    const view = new DataView(bytes);

    expect(wav.type).toBe("audio/wav");
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
  });

  it("interleaves stereo samples and clips values to PCM16 range", async () => {
    const wav = encodePcm16Wav(
      [new Float32Array([-1.5, 0.25]), new Float32Array([1.5, -0.25])],
      48_000,
    );
    const bytes = await wav.arrayBuffer();
    const view = new DataView(bytes);

    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(28, true)).toBe(192_000);
    expect(view.getInt16(44, true)).toBe(-32_768);
    expect(view.getInt16(46, true)).toBe(32_767);
    expect(view.getInt16(48, true)).toBe(8_191);
    expect(view.getInt16(50, true)).toBe(-8_192);
  });

  it("rejects malformed channel layouts", () => {
    expect(() => encodePcm16Wav([], 16_000)).toThrow(/at least one channel/i);
    expect(() =>
      encodePcm16Wav([new Float32Array(2), new Float32Array(1)], 16_000),
    ).toThrow(/same number of samples/i);
  });

  it("computes bounded playback rates and decodes base64 audio bytes", () => {
    expect(computeSegmentPlaybackRate(1.5, 2.0)).toBe(1);
    expect(computeSegmentPlaybackRate(2.4, 2.0)).toBe(1.2);
    expect(computeSegmentPlaybackRate(5.0, 2.0)).toBe(1.35);

    const decoded = new Uint8Array(decodeBase64ToArrayBuffer("SGVsbG8="));
    expect(Array.from(decoded)).toEqual([72, 101, 108, 108, 111]);
  });

  it("no-ops draft persistence cleanly when IndexedDB is unavailable", async () => {
    await expect(loadStudioDraft()).resolves.toBeNull();
    await expect(clearStudioDraft()).resolves.toBeUndefined();
    await expect(saveStudioDraft({
      video: null,
      dub: null,
      targetLanguage: "Spanish",
      originalVolume: 0.8,
      dubVolume: 1,
      autoDuck: true,
      showSubtitles: true,
      segments: [],
      selectedSegmentId: null,
      history: { undo: [], redo: [] },
      pipelineMode: null,
      updatedAt: 0,
    })).resolves.toBeUndefined();
  });
});
