export const EXTRACTION_SAMPLE_RATE = 16_000;
export const EXPORT_SAMPLE_RATE = 48_000;
const DUCKED_ORIGINAL_GAIN = 0.22;

export type AudioSource = Blob | string;

export interface MixExportOptions {
  original: AudioSource;
  dubbed: AudioSource;
  duration: number;
  originalVolume: number;
  dubbedVolume: number;
  autoDuck: boolean;
}

export function encodePcm16Wav(
  channels: readonly Float32Array[],
  sampleRate: number,
): Blob {
  if (channels.length === 0) {
    throw new Error("WAV audio must contain at least one channel.");
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error("WAV sample rate must be a positive integer.");
  }

  const frameCount = channels[0].length;
  if (channels.some((channel) => channel.length !== frameCount)) {
    throw new Error("WAV channels must have the same number of samples.");
  }

  const bytesPerSample = 2;
  const blockAlign = channels.length * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeText = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeText(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (const channel of channels) {
      const sample = Math.max(-1, Math.min(1, channel[frame]));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, value, true);
      offset += bytesPerSample;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

export async function extractAudioAsWav(source: AudioSource): Promise<Blob> {
  if (typeof window === "undefined" || typeof window.AudioContext === "undefined") {
    throw new Error("Audio extraction requires a browser with Web Audio support.");
  }

  const context = new window.AudioContext();
  try {
    const decoded = await context.decodeAudioData(await readSource(source));
    const frameCount = Math.max(1, Math.ceil(decoded.duration * EXTRACTION_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, frameCount, EXTRACTION_SAMPLE_RATE);
    const bufferSource = offline.createBufferSource();
    bufferSource.buffer = decoded;
    bufferSource.connect(offline.destination);
    bufferSource.start();

    const rendered = await offline.startRendering();
    return encodePcm16Wav([rendered.getChannelData(0)], EXTRACTION_SAMPLE_RATE);
  } finally {
    await context.close();
  }
}

export async function renderMixAsWav(options: MixExportOptions): Promise<Blob> {
  if (typeof window === "undefined" || typeof window.AudioContext === "undefined") {
    throw new Error("WAV export requires a browser with Web Audio support.");
  }
  if (!Number.isFinite(options.duration) || options.duration <= 0) {
    throw new Error("The video duration is not available yet.");
  }

  const decoder = new window.AudioContext();
  try {
    const [original, dubbed] = await Promise.all([
      decoder.decodeAudioData(await readSource(options.original)),
      decoder.decodeAudioData(await readSource(options.dubbed)),
    ]);
    const sampleRate = EXPORT_SAMPLE_RATE;
    const frameCount = Math.ceil(options.duration * sampleRate);
    const offline = new OfflineAudioContext(2, frameCount, sampleRate);

    const originalSource = offline.createBufferSource();
    originalSource.buffer = original;
    const originalGain = offline.createGain();
    originalGain.gain.value = Math.max(0, Math.min(1, options.originalVolume));
    originalSource.connect(originalGain);

    const dubbedSource = offline.createBufferSource();
    dubbedSource.buffer = dubbed;
    const dubbedGain = offline.createGain();
    dubbedGain.gain.value = Math.max(0, Math.min(1, options.dubbedVolume));
    dubbedSource.connect(dubbedGain);

    const master = offline.createGain();
    const compressor = offline.createDynamicsCompressor();
    compressor.threshold.value = -3;
    compressor.knee.value = 6;
    compressor.ratio.value = 12;
    originalGain.connect(master);
    dubbedGain.connect(master);
    master.connect(compressor);
    compressor.connect(offline.destination);

    if (options.autoDuck && dubbed.duration > 0) {
      const duckUntil = Math.min(options.duration, dubbed.duration);
      originalGain.gain.setValueAtTime(
        Math.max(0, Math.min(1, options.originalVolume)) * DUCKED_ORIGINAL_GAIN,
        0,
      );
      if (duckUntil < options.duration) {
        originalGain.gain.setValueAtTime(
          Math.max(0, Math.min(1, options.originalVolume)),
          duckUntil,
        );
      }
    }

    originalSource.start(0);
    dubbedSource.start(0);
    const mixed = await offline.startRendering();
    return encodePcm16Wav(
      Array.from({ length: mixed.numberOfChannels }, (_, channel) =>
        mixed.getChannelData(channel),
      ),
      sampleRate,
    );
  } finally {
    await decoder.close();
  }
}

async function readSource(source: AudioSource): Promise<ArrayBuffer> {
  if (typeof source !== "string") {
    return source.arrayBuffer();
  }

  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`Could not load audio source (${response.status}).`);
  }
  return response.arrayBuffer();
}
