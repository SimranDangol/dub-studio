"use client";

import {
  AudioLines,
  Download,
  FileAudio2,
  FileVideo2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  extractAudioAsWav,
  renderMixAsWav,
  type AudioSource,
} from "@/lib/media/audio";

interface SelectedMedia {
  name: string;
  url: string;
  file?: File;
}

interface MixerGraph {
  context: AudioContext;
  originalGain: GainNode;
  duckingGain: GainNode;
  dubbedGain: GainNode;
  output: MediaStreamAudioDestinationNode;
}

const SAMPLE_VIDEO: SelectedMedia = {
  name: "City sample",
  url: "/samples/city-sample.webm",
};
const SAMPLE_AUDIO: SelectedMedia = {
  name: "Dub sample",
  url: "/samples/dub-sample.wav",
};
const DUCKED_GAIN = 0.22;
const mixerGraphs = new WeakMap<HTMLVideoElement, MixerGraph>();
const mixerCleanupTimers = new WeakMap<HTMLVideoElement, number>();

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : "The media operation failed.";
}

function formatTime(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safeSeconds / 60).toString().padStart(2, "0");
  const remainder = Math.floor(safeSeconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function mediaSource(media: SelectedMedia): AudioSource {
  return media.file ?? media.url;
}

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.01) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const handleSeeked = () => {
      video.removeEventListener("error", handleError);
      resolve();
    };
    const handleError = () => {
      video.removeEventListener("seeked", handleSeeked);
      reject(new Error("The video could not seek to the requested position."));
    };

    video.addEventListener("seeked", handleSeeked, { once: true });
    video.addEventListener("error", handleError, { once: true });
    video.currentTime = time;
  });
}

export default function MediaStudio() {
  const [video, setVideo] = useState<SelectedMedia>(SAMPLE_VIDEO);
  const [dub, setDub] = useState<SelectedMedia>(SAMPLE_AUDIO);
  const [originalVolume, setOriginalVolume] = useState(0.8);
  const [dubVolume, setDubVolume] = useState(1);
  const [autoDuck, setAutoDuck] = useState(true);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [exporting, setExporting] = useState<"extract" | "wav" | "webm" | null>(null);
  const [audioReady, setAudioReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const dubRef = useRef<HTMLAudioElement>(null);
  const graphRef = useRef<MixerGraph | null>(null);
  const videoObjectUrlRef = useRef<string | null>(null);
  const dubObjectUrlRef = useRef<string | null>(null);
  const autoDuckRef = useRef(autoDuck);

  const setDucking = useCallback((active: boolean) => {
    const graph = graphRef.current;
    if (!graph) {
      return;
    }
    const amount = active && autoDuckRef.current ? DUCKED_GAIN : 1;
    const parameter = graph.duckingGain.gain;
    parameter.cancelScheduledValues(graph.context.currentTime);
    parameter.setTargetAtTime(amount, graph.context.currentTime, 0.035);
  }, []);

  useEffect(() => {
    const videoElement = videoRef.current;
    const dubElement = dubRef.current;
    if (!videoElement || !dubElement) {
      return;
    }
    if (typeof window.AudioContext === "undefined") {
      void Promise.resolve().then(() => {
        setError("This browser does not support Web Audio playback.");
      });
      return;
    }

    let context: AudioContext | null = null;
    let disposed = false;
    try {
      const cleanupTimer = mixerCleanupTimers.get(videoElement);
      if (cleanupTimer !== undefined) {
        window.clearTimeout(cleanupTimer);
        mixerCleanupTimers.delete(videoElement);
      }

      let graph = mixerGraphs.get(videoElement);
      if (!graph || graph.context.state === "closed") {
        context = new window.AudioContext();
        const videoSource = context.createMediaElementSource(videoElement);
        const dubSource = context.createMediaElementSource(dubElement);
        const originalGain = context.createGain();
        const duckingGain = context.createGain();
        const dubbedGain = context.createGain();
        const master = context.createGain();
        const compressor = context.createDynamicsCompressor();
        const output = context.createMediaStreamDestination();

        compressor.threshold.value = -3;
        compressor.knee.value = 6;
        compressor.ratio.value = 12;

        videoSource.connect(originalGain);
        originalGain.connect(duckingGain);
        duckingGain.connect(master);
        dubSource.connect(dubbedGain);
        dubbedGain.connect(master);
        master.connect(compressor);
        compressor.connect(context.destination);
        compressor.connect(output);
        graph = { context, originalGain, duckingGain, dubbedGain, output };
        mixerGraphs.set(videoElement, graph);
      }
      context = graph.context;
      graphRef.current = graph;
      void Promise.resolve().then(() => {
        if (!disposed) {
          setAudioReady(true);
        }
      });

      const syncDubToVideo = () => {
        const audioDuration = dubElement.duration;
        if (Number.isFinite(audioDuration) && videoElement.currentTime >= audioDuration) {
          dubElement.pause();
          return false;
        }
        dubElement.currentTime = videoElement.currentTime;
        return true;
      };

      const handleVideoPlay = () => {
        void context?.resume().then(async () => {
          if (videoElement.paused || !syncDubToVideo()) {
            return;
          }
          try {
            await dubElement.play();
          } catch (playError) {
            setError(`Could not play the dub track: ${messageFromError(playError)}`);
          }
        }).catch((resumeError: unknown) => {
          setError(`Could not resume the audio engine: ${messageFromError(resumeError)}`);
        });
      };
      const handleVideoPause = () => dubElement.pause();
      const handleVideoSeeked = () => {
        if (!syncDubToVideo()) {
          return;
        }
        if (!videoElement.paused && dubElement.paused) {
          void dubElement.play().catch((playError: unknown) => {
            setError(`Could not resume the dub track: ${messageFromError(playError)}`);
          });
        }
      };
      const handleTimeUpdate = () => {
        if (!dubElement.paused && Math.abs(dubElement.currentTime - videoElement.currentTime) > 0.2) {
          syncDubToVideo();
        }
      };
      const handleDubPlay = () => setDucking(true);
      const handleDubPause = () => setDucking(false);
      const handleMediaError = () => {
        setError("The selected media could not be decoded by this browser.");
      };

      videoElement.addEventListener("play", handleVideoPlay);
      videoElement.addEventListener("pause", handleVideoPause);
      videoElement.addEventListener("seeked", handleVideoSeeked);
      videoElement.addEventListener("timeupdate", handleTimeUpdate);
      videoElement.addEventListener("error", handleMediaError);
      dubElement.addEventListener("play", handleDubPlay);
      dubElement.addEventListener("pause", handleDubPause);
      dubElement.addEventListener("ended", handleDubPause);
      dubElement.addEventListener("error", handleMediaError);

      return () => {
        disposed = true;
        videoElement.removeEventListener("play", handleVideoPlay);
        videoElement.removeEventListener("pause", handleVideoPause);
        videoElement.removeEventListener("seeked", handleVideoSeeked);
        videoElement.removeEventListener("timeupdate", handleTimeUpdate);
        videoElement.removeEventListener("error", handleMediaError);
        dubElement.removeEventListener("play", handleDubPlay);
        dubElement.removeEventListener("pause", handleDubPause);
        dubElement.removeEventListener("ended", handleDubPause);
        dubElement.removeEventListener("error", handleMediaError);
        setAudioReady(false);
        const cleanupTimer = window.setTimeout(() => {
          if (mixerGraphs.get(videoElement) === graph) {
            mixerGraphs.delete(videoElement);
            graphRef.current = null;
            void graph.context.close();
          }
          mixerCleanupTimers.delete(videoElement);
        }, 0);
        mixerCleanupTimers.set(videoElement, cleanupTimer);
      };
    } catch (setupError) {
      void Promise.resolve().then(() => {
        if (!disposed) {
          setError(`Could not initialize the audio mixer: ${messageFromError(setupError)}`);
        }
      });
      void context?.close();
    }
  }, [setDucking]);

  useEffect(() => {
    autoDuckRef.current = autoDuck;
    const graph = graphRef.current;
    if (!graph) {
      return;
    }
    graph.originalGain.gain.setTargetAtTime(
      originalVolume,
      graph.context.currentTime,
      0.025,
    );
    graph.dubbedGain.gain.setTargetAtTime(
      dubVolume,
      graph.context.currentTime,
      0.025,
    );
    setDucking(Boolean(dubRef.current && !dubRef.current.paused));
  }, [autoDuck, dubVolume, originalVolume, setDucking]);

  useEffect(() => {
    const videoElement = videoRef.current;
    const audioElement = dubRef.current;
    videoElement?.pause();
    audioElement?.pause();
    if (videoElement) {
      videoElement.load();
    }
  }, [video.url]);

  useEffect(() => {
    dubRef.current?.pause();
    if (dubRef.current) {
      dubRef.current.load();
    }
  }, [dub.url]);

  useEffect(() => {
    return () => {
      if (videoObjectUrlRef.current) {
        URL.revokeObjectURL(videoObjectUrlRef.current);
      }
      if (dubObjectUrlRef.current) {
        URL.revokeObjectURL(dubObjectUrlRef.current);
      }
    };
  }, []);

  const replaceVideo = (file: File) => {
    if (videoObjectUrlRef.current) {
      URL.revokeObjectURL(videoObjectUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    videoObjectUrlRef.current = url;
    setVideo({ name: file.name, url, file });
    setError(null);
    setNotice(null);
  };

  const replaceDub = (file: File) => {
    if (dubObjectUrlRef.current) {
      URL.revokeObjectURL(dubObjectUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    dubObjectUrlRef.current = url;
    setDub({ name: file.name, url, file });
    setError(null);
    setNotice(null);
  };

  const restoreSamples = () => {
    if (videoObjectUrlRef.current) {
      URL.revokeObjectURL(videoObjectUrlRef.current);
      videoObjectUrlRef.current = null;
    }
    if (dubObjectUrlRef.current) {
      URL.revokeObjectURL(dubObjectUrlRef.current);
      dubObjectUrlRef.current = null;
    }
    setVideo(SAMPLE_VIDEO);
    setDub(SAMPLE_AUDIO);
    setError(null);
    setNotice(null);
  };

  const handleExtract = async () => {
    setError(null);
    setNotice(null);
    setExporting("extract");
    try {
      const wav = await extractAudioAsWav(mediaSource(video));
      downloadBlob(wav, "original-16khz-mono.wav");
      setNotice("Original audio extracted as 16 kHz mono WAV.");
    } catch (extractError) {
      setError(`Could not extract audio: ${messageFromError(extractError)}`);
    } finally {
      setExporting(null);
    }
  };

  const handleWavExport = async () => {
    setError(null);
    setNotice(null);
    setExporting("wav");
    try {
      const wav = await renderMixAsWav({
        original: mediaSource(video),
        dubbed: mediaSource(dub),
        duration,
        originalVolume,
        dubbedVolume: dubVolume,
        autoDuck,
      });
      downloadBlob(wav, "dub-studio-mix.wav");
      setNotice("Mixed audio exported as a 48 kHz WAV file.");
    } catch (exportError) {
      setError(`Could not export WAV: ${messageFromError(exportError)}`);
    } finally {
      setExporting(null);
    }
  };

  const handleWebmExport = async () => {
    const videoElement = videoRef.current;
    const graph = graphRef.current;
    if (!videoElement || !graph) {
      setError("The video and audio mixer are not ready for export.");
      return;
    }
    if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
      setError("This browser does not support canvas-based WebM export.");
      return;
    }

    const mimeType = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ].find((candidate) => MediaRecorder.isTypeSupported(candidate));
    if (!mimeType) {
      setError("This browser does not support a WebM recording format.");
      return;
    }

    setError(null);
    setNotice(null);
    setExporting("webm");
    const previousTime = videoElement.currentTime;
    const wasPlaying = !videoElement.paused;
    const dubElement = dubRef.current;
    const canvas = document.createElement("canvas");
    canvas.width = videoElement.videoWidth || 960;
    canvas.height = videoElement.videoHeight || 540;
    const canvasContext = canvas.getContext("2d");
    if (!canvasContext) {
      setError("Could not initialize the video export canvas.");
      setExporting(null);
      return;
    }

    let canvasStream: MediaStream | null = null;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    try {
      canvasStream = canvas.captureStream(24);
      stream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...graph.output.stream.getAudioTracks(),
      ]);
      recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 1_500_000,
        audioBitsPerSecond: 128_000,
      });
    } catch (recorderError) {
      stream?.getTracks().forEach((track) => track.stop());
      canvasStream?.getTracks().forEach((track) => track.stop());
      setError(`Could not initialize WebM recording: ${messageFromError(recorderError)}`);
      setExporting(null);
      return;
    }

    if (!canvasStream || !stream || !recorder) {
      setError("Could not initialize WebM recording.");
      setExporting(null);
      return;
    }
    const chunks: BlobPart[] = [];
    let animationFrame = 0;
    let resolveRecording: ((blob: Blob) => void) | null = null;
    let rejectRecording: ((reason: Error) => void) | null = null;
    let rejectPlayback: (reason: Error) => void = () => {};
    const recorded = new Promise<Blob>((resolve, reject) => {
      resolveRecording = resolve;
      rejectRecording = reject;
    });
    void recorded.catch(() => undefined);

    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    });
    recorder.addEventListener("error", () => {
      const recordingError = new Error("The browser recorder reported an error.");
      rejectRecording?.(recordingError);
      rejectPlayback(recordingError);
    });
    recorder.addEventListener("stop", () => {
      resolveRecording?.(new Blob(chunks, { type: recorder.mimeType || mimeType }));
    });

    const drawFrame = () => {
      if (videoElement.videoWidth > 0 && videoElement.videoHeight > 0) {
        canvasContext.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
      }
      if (!videoElement.ended) {
        animationFrame = window.requestAnimationFrame(drawFrame);
      }
    };

    let removePlaybackListeners = () => {};
    try {
      videoElement.pause();
      dubElement?.pause();
      await seekTo(videoElement, 0);
      if (dubElement) {
        dubElement.currentTime = 0;
      }
      await graph.context.resume();

      const playbackEnded = new Promise<void>((resolve, reject) => {
        rejectPlayback = reject;
        const handleEnded = () => {
          videoElement.removeEventListener("error", handleError);
          resolve();
        };
        const handleError = () => {
          videoElement.removeEventListener("ended", handleEnded);
          reject(new Error("The video stopped because of a playback error."));
        };
        videoElement.addEventListener("ended", handleEnded, { once: true });
        videoElement.addEventListener("error", handleError, { once: true });
        removePlaybackListeners = () => {
          videoElement.removeEventListener("ended", handleEnded);
          videoElement.removeEventListener("error", handleError);
        };
      });

      drawFrame();
      recorder.start(250);
      await videoElement.play();
      await playbackEnded;
      if (recorder.state === "recording") {
        recorder.stop();
      }
      const webm = await recorded;
      if (webm.size === 0) {
        throw new Error("The browser produced an empty WebM file.");
      }
      downloadBlob(webm, "dub-studio-mix.webm");
      setNotice("Mixed video exported as a WebM file.");
    } catch (exportError) {
      removePlaybackListeners();
      rejectPlayback(new Error("WebM playback did not finish."));
      if (recorder.state === "recording") {
        recorder.stop();
      }
      setError(`Could not export WebM: ${messageFromError(exportError)}`);
    } finally {
      removePlaybackListeners();
      window.cancelAnimationFrame(animationFrame);
      videoElement.pause();
      dubElement?.pause();
      videoElement.currentTime = previousTime;
      if (wasPlaying) {
        void videoElement.play().catch((playError: unknown) => {
          setError(`Could not resume playback: ${messageFromError(playError)}`);
        });
      }
      stream.getTracks().forEach((track) => track.stop());
      canvasStream.getTracks().forEach((track) => track.stop());
      setExporting(null);
    }
  };

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <section aria-labelledby="media-engine-heading" className="media-engine">
      <div className="media-engine-heading">
        <div>
          <p className="eyebrow">BROWSER MEDIA ENGINE</p>
          <h2 id="media-engine-heading">Try the media workspace</h2>
          <p>Preview a clip, balance the mix, and export without uploading media to a server.</p>
        </div>
        <button className="text-button sample-reset" onClick={restoreSamples} type="button">
          <RotateCcw size={13} /> Restore samples
        </button>
      </div>

      <div className="media-toolbar">
        <div className="media-source">
          <FileVideo2 aria-hidden="true" size={15} />
          <span title={video.name}>{video.name}</span>
          <label className="media-upload-button">
            Choose video
            <input
              accept="video/*"
              aria-label="Choose a video file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) {
                  replaceVideo(file);
                }
                event.currentTarget.value = "";
              }}
              type="file"
            />
          </label>
        </div>
        <div className="media-source">
          <FileAudio2 aria-hidden="true" size={15} />
          <span title={dub.name}>{dub.name}</span>
          <label className="media-upload-button">
            Choose dub
            <input
              accept="audio/*"
              aria-label="Choose a dubbed audio file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) {
                  replaceDub(file);
                }
                event.currentTarget.value = "";
              }}
              type="file"
            />
          </label>
        </div>
      </div>

      <div className="media-workspace">
        <div className="media-player">
          <video
            aria-label="Video preview"
            className="media-video"
            controls
            onDurationChange={(event) => {
              const nextDuration = event.currentTarget.duration;
              setDuration(Number.isFinite(nextDuration) ? nextDuration : 0);
            }}
            onLoadedMetadata={(event) => {
              const nextDuration = event.currentTarget.duration;
              setDuration(Number.isFinite(nextDuration) ? nextDuration : 0);
            }}
            onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
            playsInline
            preload="metadata"
            ref={videoRef}
            src={video.url}
          >
            Your browser does not support HTML video.
          </video>
          <div className="media-timeline">
            <span>{formatTime(currentTime)}</span>
            <input
              aria-label="Seek video"
              disabled={!duration}
              max={duration || 0}
              min={0}
              onChange={(event) => {
                const nextTime = Number(event.currentTarget.value);
                if (videoRef.current) {
                  videoRef.current.currentTime = nextTime;
                  setCurrentTime(nextTime);
                }
              }}
              style={{ "--timeline-progress": `${progress}%` } as CSSProperties}
              type="range"
              value={Math.min(currentTime, duration)}
            />
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        <div className="mixer-panel">
          <div className="mixer-title">
            <span className="mixer-icon"><AudioLines size={16} /></span>
            <div><h3>Audio mixer</h3><p>{audioReady ? "Web Audio connected" : "Setting up Web Audio…"}</p></div>
            <span aria-label={audioReady ? "Audio ready" : "Audio unavailable"} className={`audio-ready ${audioReady ? "is-ready" : ""}`} />
          </div>

          <label className="mixer-channel">
            <span className="mixer-label"><Volume2 size={14} /> Original audio <output>{Math.round(originalVolume * 100)}%</output></span>
            <input
              aria-label="Original audio volume"
              max={1}
              min={0}
              onChange={(event) => setOriginalVolume(Number(event.currentTarget.value))}
              step={0.01}
              type="range"
              value={originalVolume}
            />
          </label>

          <label className="mixer-channel dub-channel">
            <span className="mixer-label"><AudioLines size={14} /> Dub track <output>{Math.round(dubVolume * 100)}%</output></span>
            <input
              aria-label="Dub track volume"
              max={1}
              min={0}
              onChange={(event) => setDubVolume(Number(event.currentTarget.value))}
              step={0.01}
              type="range"
              value={dubVolume}
            />
          </label>

          <label className="duck-toggle">
            <input
              checked={autoDuck}
              onChange={(event) => setAutoDuck(event.currentTarget.checked)}
              type="checkbox"
            />
            <span className="toggle-track" />
            <span><strong>Auto-duck original</strong><small>Lower the original while the dub plays</small></span>
          </label>
          <audio aria-label="Dub audio track" preload="auto" ref={dubRef} src={dub.url} />
        </div>
      </div>

      <div className="media-export-bar">
        <div className="mixer-status">
          <span className={audioReady ? "status-dot ready" : "status-dot"} />
          {audioReady ? "Audio synced to video playback" : "Waiting for audio engine"}
        </div>
        <div className="media-export-actions">
          <button
            className="button button-secondary"
            disabled={exporting !== null}
            onClick={() => void handleExtract()}
            type="button"
          >
            <Download size={14} />
            {exporting === "extract" ? "Extracting…" : "Extract 16 kHz WAV"}
          </button>
          <button
            className="button button-secondary"
            disabled={exporting !== null || duration <= 0}
            onClick={() => void handleWavExport()}
            type="button"
          >
            <Download size={14} />
            {exporting === "wav" ? "Rendering…" : "Export mix WAV"}
          </button>
          <button
            className="button button-primary"
            disabled={exporting !== null || duration <= 0 || !audioReady}
            onClick={() => void handleWebmExport()}
            type="button"
          >
            {exporting === "webm" ? <Pause size={14} /> : <Play size={14} fill="currentColor" />}
            {exporting === "webm" ? "Recording…" : "Export video WebM"}
          </button>
        </div>
      </div>

      {error && <p className="media-message error-message" role="alert">{error}</p>}
      {notice && <p className="media-message success-message" role="status">{notice}</p>}
    </section>
  );
}
