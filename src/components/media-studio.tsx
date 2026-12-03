"use client";

import {
  AudioLines,
  Captions,
  Download,
  KeyRound,
  Languages,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import AgentPanel, { type AgentLogEntry } from "@/components/agent-panel";
import SegmentTimeline, { type StudioSegment } from "@/components/segment-timeline";
import {
  evaluateTimeline,
  type CreativeToolCall,
  type Timeline,
  type TimelineEvaluation,
  type TimelineHistory,
} from "@/lib/agent/tools";
import {
  extractAudioAsWav,
  renderDubSegmentsAsWav,
  renderMixAsWav,
  type AudioSource,
} from "@/lib/media/audio";
import {
  clearStudioDraft,
  loadStudioDraft,
  saveStudioDraft,
} from "@/lib/media/draft-storage";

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

interface TranscribeResponse {
  segments: Array<{ id: string; start: number; end: number; text: string }>;
  mode: "provider" | "demo";
  fallbackReason: string | null;
  duration: number;
  remaining: number;
  error?: string;
}

interface DubJobResponse {
  jobId: string;
  status: "queued" | "processing" | "completed" | "failed";
  stage: "translation" | "synthesis" | "complete";
  targetLanguage: string;
  segments: Array<{
    id: string;
    start: number;
    end: number;
    text: string;
    adaptedText: string;
    audioBase64: string | null;
    audioContentType: "audio/mpeg" | null;
    fallbackReason: string | null;
  }>;
  progress: { completed: number; total: number };
  mode: "provider" | "demo" | "mixed";
  fallbackReason: string | null;
  error: string | null;
}

interface AgentApiResponse {
  timeline: Timeline;
  history: TimelineHistory;
  toolCalls: CreativeToolCall[];
  regeneratedAudio?: Record<string, {
    audioBase64: string | null;
    audioContentType: "audio/mpeg" | null;
    fallbackReason: string | null;
  }>;
  evaluation: TimelineEvaluation;
  mode: "provider" | "demo" | "local";
  fallbackReason?: string | null;
  summary: string;
  error?: string;
}

interface HealthSummary {
  providers: {
    groq: boolean;
    gemini: boolean;
    elevenlabs: boolean;
  };
  storage: "redis" | "memory" | "misconfigured";
  telemetry: {
    totalRequests: number;
    avgLatencyMs: number;
    charsSynthesized: number;
  };
}

const SAMPLE_VIDEO: SelectedMedia = {
  name: "Video Project.mp4",
  url: "/samples/video-project.mp4",
};

const SAMPLE_AUDIO: SelectedMedia = {
  name: "dub-sample.wav",
  url: "/samples/dub-sample.wav",
};

const INITIAL_SAMPLE_SEGMENTS: StudioSegment[] = [
  {
    id: "segment-1",
    start: 0,
    end: 1.5,
    sourceDuration: 1.5,
    sourceText: "Welcome to the city skyline at dusk.",
    adaptedText: "Bienvenidos al horizonte de la ciudad al anochecer.",
    audioBase64: null,
    fallbackReason: "Sample preview segment",
  },
  {
    id: "segment-2",
    start: 1.6,
    end: 3.1,
    sourceDuration: 1.5,
    sourceText: "Every voice stays tightly in sync.",
    adaptedText: "Cada voz se mantiene perfectamente sincronizada.",
    audioBase64: null,
    fallbackReason: "Sample preview segment",
  },
];

function subtitleText(segment: StudioSegment, showAdaptedText: boolean): string {
  return showAdaptedText && segment.adaptedText
    ? segment.adaptedText
    : segment.sourceText;
}

const LANGUAGES = [
  "Spanish",
  "French",
  "German",
  "Hindi",
  "Japanese",
  "Portuguese",
  "Italian",
  "Korean",
];

const DUCKED_GAIN = 0.22;
const EMPTY_HISTORY: TimelineHistory = { undo: [], redo: [] };
const mixerGraphs = new WeakMap<HTMLVideoElement, MixerGraph>();
const mixerCleanupTimers = new WeakMap<HTMLVideoElement, number>();

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : "The operation failed.";
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const mins = Math.floor(safe / 60).toString().padStart(2, "0");
  const secs = Math.floor(safe % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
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

function toTimelinePayload(
  segments: StudioSegment[],
  originalVolume: number,
  dubbedVolume: number,
  autoDuck: boolean,
): Timeline {
  return {
    segments: segments.map((item) => ({
      id: item.id,
      start: item.start,
      end: item.end,
      sourceDuration: item.sourceDuration,
      sourceText: item.sourceText,
      adaptedText: item.adaptedText,
    })),
    originalVolume,
    dubbedVolume,
    autoDuck,
  };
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

function drawSubtitleOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
): void {
  const fontSize = Math.max(16, Math.round(height * 0.042));
  ctx.save();
  ctx.font = `600 ${fontSize}px Inter, ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const paddingX = 18;
  const boxHeight = fontSize + 18;
  const textWidth = Math.min(width - 48, ctx.measureText(text).width + paddingX * 2);
  const x = (width - textWidth) / 2;
  const y = height - boxHeight - 20;

  ctx.fillStyle = "rgba(9, 9, 11, 0.8)";
  ctx.beginPath();
  ctx.roundRect(x, y, textWidth, boxHeight, 6);
  ctx.fill();

  ctx.fillStyle = "#fafafa";
  ctx.fillText(text, width / 2, y + boxHeight / 2, width - 72);
  ctx.restore();
}

export default function MediaStudio() {
  const [video, setVideo] = useState<SelectedMedia>(SAMPLE_VIDEO);
  const [dub, setDub] = useState<SelectedMedia>(SAMPLE_AUDIO);
  const [targetLanguage, setTargetLanguage] = useState("Spanish");
  const [unlockCode, setUnlockCode] = useState("");
  const [showUnlockInput, setShowUnlockInput] = useState(false);

  const [originalVolume, setOriginalVolume] = useState(0.8);
  const [dubVolume, setDubVolume] = useState(1);
  const [autoDuck, setAutoDuck] = useState(true);
  const [showSubtitles, setShowSubtitles] = useState(true);

  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioReady, setAudioReady] = useState(false);

  const [segments, setSegments] = useState<StudioSegment[]>(INITIAL_SAMPLE_SEGMENTS);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>("segment-1");
  const [history, setHistory] = useState<TimelineHistory>(EMPTY_HISTORY);
  const [agentLogs, setAgentLogs] = useState<AgentLogEntry[]>([]);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);

  const [pipelineStage, setPipelineStage] = useState<string | null>(null);
  const [pipelineMode, setPipelineMode] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [exporting, setExporting] = useState<"extract" | "wav" | "webm" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const dubRef = useRef<HTMLAudioElement>(null);
  const graphRef = useRef<MixerGraph | null>(null);
  const videoObjectUrlRef = useRef<string | null>(null);
  const dubObjectUrlRef = useRef<string | null>(null);
  const autoDuckRef = useRef(autoDuck);
  const segmentsRef = useRef(segments);
  const showSubtitlesRef = useRef(showSubtitles);
  const showAdaptedSubtitlesRef = useRef(false);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const draftLoadedRef = useRef(false);

  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);

  useEffect(() => {
    showSubtitlesRef.current = showSubtitles;
  }, [showSubtitles]);

  useEffect(() => {
    showAdaptedSubtitlesRef.current = pipelineMode !== null;
  }, [pipelineMode]);

  const evaluation = useMemo<TimelineEvaluation | null>(() => {
    if (segments.length === 0) {
      return null;
    }
    return evaluateTimeline(
      toTimelinePayload(segments, originalVolume, dubVolume, autoDuck),
    );
  }, [segments, originalVolume, dubVolume, autoDuck]);

  const activeSubtitle = useMemo(() => {
    const match = segments.find(
      (item) => currentTime >= item.start && currentTime <= item.end,
    );
    return match ? subtitleText(match, pipelineMode !== null) : null;
  }, [segments, currentTime, pipelineMode]);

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
        setIsPlaying(true);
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
      const handleVideoPause = () => {
        setIsPlaying(false);
        dubElement.pause();
      };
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
    graph.originalGain.gain.setTargetAtTime(originalVolume, graph.context.currentTime, 0.025);
    graph.dubbedGain.gain.setTargetAtTime(dubVolume, graph.context.currentTime, 0.025);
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

  const refreshHealth = useCallback(async () => {
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as HealthSummary;
      setHealth(data);
    } catch {
      // Health telemetry refresh is informational only.
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => refreshHealth());
  }, [refreshHealth]);

  useEffect(() => {
    let active = true;
    void loadStudioDraft()
      .then((draft) => {
        if (!active || !draft) {
          return;
        }
        if (draft.video) {
          if (videoObjectUrlRef.current) {
            URL.revokeObjectURL(videoObjectUrlRef.current);
          }
          const url = URL.createObjectURL(draft.video.blob);
          videoObjectUrlRef.current = url;
          setVideo({
            name: draft.video.name,
            url,
            file: new File([draft.video.blob], draft.video.name, {
              type: draft.video.blob.type || "video/mp4",
            }),
          });
        }
        if (draft.dub) {
          if (dubObjectUrlRef.current) {
            URL.revokeObjectURL(dubObjectUrlRef.current);
          }
          const url = URL.createObjectURL(draft.dub.blob);
          dubObjectUrlRef.current = url;
          setDub({
            name: draft.dub.name,
            url,
            file: new File([draft.dub.blob], draft.dub.name, {
              type: draft.dub.blob.type || "audio/wav",
            }),
          });
        }
        setTargetLanguage(draft.targetLanguage);
        setOriginalVolume(draft.originalVolume);
        setDubVolume(draft.dubVolume);
        setAutoDuck(draft.autoDuck);
        setShowSubtitles(draft.showSubtitles);
        setSegments(draft.segments);
        setSelectedSegmentId(draft.selectedSegmentId);
        setHistory(draft.history);
        setPipelineMode(draft.pipelineMode);
        for (const item of draft.segments) {
          if (item.audioBase64) {
            audioCacheRef.current.set(`${item.id}::${item.adaptedText}`, item.audioBase64);
          }
        }
        setNotice("Restored your saved project from browser storage.");
      })
      .catch(() => {
        // Ignore IndexedDB unavailability.
      })
      .finally(() => {
        if (active) {
          draftLoadedRef.current = true;
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!draftLoadedRef.current) {
      return;
    }
    const hasCustomProject = Boolean(
      video.file
      || dub.file
      || pipelineMode !== null
      || history.undo.length > 0
      || history.redo.length > 0,
    );
    if (!hasCustomProject) {
      void clearStudioDraft().catch(() => undefined);
      return;
    }
    void saveStudioDraft({
      video: video.file ? { name: video.name, blob: video.file } : null,
      dub: dub.file ? { name: dub.name, blob: dub.file } : null,
      targetLanguage,
      originalVolume,
      dubVolume,
      autoDuck,
      showSubtitles,
      segments,
      selectedSegmentId,
      history,
      pipelineMode,
      updatedAt: Date.now(),
    }).catch(() => undefined);
  }, [
    autoDuck,
    dub.file,
    dub.name,
    dubVolume,
    history,
    originalVolume,
    pipelineMode,
    segments,
    selectedSegmentId,
    showSubtitles,
    targetLanguage,
    video.file,
    video.name,
  ]);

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

  const authHeaders = useCallback((): Record<string, string> => {
    const trimmed = unlockCode.trim();
    return trimmed ? { "x-dub-unlock-code": trimmed } : {};
  }, [unlockCode]);

  const setDubBlob = useCallback((blob: Blob, name: string) => {
    if (dubObjectUrlRef.current) {
      URL.revokeObjectURL(dubObjectUrlRef.current);
    }
    const url = URL.createObjectURL(blob);
    dubObjectUrlRef.current = url;
    setDub({ name, url, file: new File([blob], name, { type: blob.type || "audio/wav" }) });
  }, []);

  const replaceVideo = (file: File) => {
    if (videoObjectUrlRef.current) {
      URL.revokeObjectURL(videoObjectUrlRef.current);
    }
    if (dubObjectUrlRef.current) {
      URL.revokeObjectURL(dubObjectUrlRef.current);
      dubObjectUrlRef.current = null;
    }
    const url = URL.createObjectURL(file);
    videoObjectUrlRef.current = url;
    setVideo({ name: file.name, url, file });
    setDub(SAMPLE_AUDIO);
    setSegments([]);
    setSelectedSegmentId(null);
    setHistory(EMPTY_HISTORY);
    setPipelineMode(null);
    setError(null);
    setNotice("Video loaded. Click Transcribe & Dub to generate localized segments.");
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
    setSegments(INITIAL_SAMPLE_SEGMENTS);
    setSelectedSegmentId("segment-1");
    setHistory(EMPTY_HISTORY);
    setPipelineMode(null);
    setError(null);
    setNotice("Sample clip and timeline restored.");
    void clearStudioDraft().catch(() => undefined);
  };

  const togglePlayPause = () => {
    const videoElement = videoRef.current;
    if (!videoElement) {
      return;
    }
    void graphRef.current?.context.resume();
    if (videoElement.paused) {
      if (videoElement.ended || (duration > 0 && videoElement.currentTime >= duration - 0.05)) {
        videoElement.currentTime = 0;
        setCurrentTime(0);
      }
      void videoElement.play().catch((playError: unknown) => {
        setError(`Could not start playback: ${messageFromError(playError)}`);
      });
    } else {
      videoElement.pause();
    }
  };

  const handleSelectSegment = (segment: StudioSegment) => {
    setSelectedSegmentId(segment.id);
    if (videoRef.current) {
      videoRef.current.currentTime = segment.start;
      setCurrentTime(segment.start);
    }
  };

  const handleTranscribeAndDub = async () => {
    setError(null);
    setNotice(null);
    setPipelineMode(null);

    try {
      setPipelineStage("Extracting 16 kHz audio…");
      const wavBlob = await extractAudioAsWav(mediaSource(video));

      setPipelineStage("Transcribing speech…");
      const formData = new FormData();
      formData.append("audio", new File([wavBlob], "clip.wav", { type: "audio/wav" }));

      const transcribeRes = await fetch("/api/transcribe", {
        method: "POST",
        headers: authHeaders(),
        body: formData,
      });
      const transcribeData = (await transcribeRes.json()) as TranscribeResponse;
      if (!transcribeRes.ok) {
        throw new Error(transcribeData.error || "Transcription failed.");
      }

      setPipelineStage(`Creating ${targetLanguage} dub job…`);
      const createRes = await fetch("/api/jobs/dub", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders(),
        },
        body: JSON.stringify({
          targetLanguage,
          segments: transcribeData.segments,
        }),
      });
      const created = (await createRes.json()) as { jobId?: string; error?: string };
      if (!createRes.ok || !created.jobId) {
        throw new Error(created.error || "Could not start dubbing job.");
      }

      let job: DubJobResponse | null = null;
      for (let step = 0; step < 20; step += 1) {
        const advanceRes = await fetch(`/api/jobs/${created.jobId}`, {
          method: "POST",
          headers: authHeaders(),
        });
        const advanceData = (await advanceRes.json()) as DubJobResponse & { error?: string };
        if (!advanceRes.ok) {
          throw new Error(advanceData.error || "Dubbing job step failed.");
        }
        job = advanceData;

        if (job.stage === "translation") {
          setPipelineStage(`Translating to ${targetLanguage}…`);
        } else if (job.stage === "synthesis") {
          setPipelineStage(
            `Synthesizing voice ${job.progress.completed}/${job.progress.total}…`,
          );
        }
        if (job.status === "completed" || job.status === "failed") {
          break;
        }
      }

      if (!job || job.status === "failed") {
        throw new Error(job?.error || "Dubbing job did not complete.");
      }

      const nextSegments: StudioSegment[] = job.segments.map((item) => ({
        id: item.id,
        start: item.start,
        end: item.end,
        sourceDuration: Number((item.end - item.start).toFixed(3)),
        sourceText: item.text,
        adaptedText: item.adaptedText,
        audioBase64: item.audioBase64,
        fallbackReason: item.fallbackReason,
      }));

      setSegments(nextSegments);
      setSelectedSegmentId(nextSegments[0]?.id ?? null);
      setHistory(EMPTY_HISTORY);
      for (const item of nextSegments) {
        if (item.audioBase64) {
          audioCacheRef.current.set(`${item.id}::${item.adaptedText}`, item.audioBase64);
        }
      }

      const hasGeneratedAudio = nextSegments.some((item) => Boolean(item.audioBase64));
      if (hasGeneratedAudio) {
        setPipelineStage("Aligning dubbed audio track…");
        const stitched = await renderDubSegmentsAsWav(
          nextSegments,
          Math.max(duration, transcribeData.duration),
        );
        if (stitched) {
          setDubBlob(stitched, `dub-${targetLanguage.toLowerCase()}.wav`);
          setOriginalVolume(0);
        }
      }

      const modeSummary = `${transcribeData.mode === "provider" ? "Groq" : "Demo STT"} → ${
        job.mode === "provider"
          ? "Gemini + ElevenLabs"
          : job.mode === "mixed"
            ? "Mixed Provider/Demo"
            : "Demo Adaptation"
      }`;
      setPipelineMode(modeSummary);
      setNotice(
        job.fallbackReason
          ? `Dub timeline ready (${modeSummary}). Note: ${job.fallbackReason}`
          : `Dubbing complete in ${targetLanguage} (${nextSegments.length} synced segments).`,
      );
    } catch (pipelineError) {
      setError(messageFromError(pipelineError));
    } finally {
      setPipelineStage(null);
      void refreshHealth();
    }
  };

  const applyAgentResponse = async (
    label: string,
    payload: Record<string, unknown>,
  ) => {
    setAgentBusy(true);
    setAgentError(null);
    try {
      const response = await fetch("/api/agent", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders(),
        },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as AgentApiResponse;
      if (!response.ok) {
        throw new Error(data.error || "Creative agent request failed.");
      }

      const previousById = new Map(segments.map((item) => [item.id, item]));
      let timingsChanged = false;
      let audioChanged = false;
      const mergedSegments: StudioSegment[] = data.timeline.segments.map((item) => {
        const previous = previousById.get(item.id);
        if (previous && (previous.start !== item.start || previous.end !== item.end)) {
          timingsChanged = true;
        }
        const regen = data.regeneratedAudio?.[item.id];
        if (regen?.audioBase64) {
          audioCacheRef.current.set(`${item.id}::${item.adaptedText}`, regen.audioBase64);
        }
        const cachedAudio = audioCacheRef.current.get(`${item.id}::${item.adaptedText}`) ?? null;
        const nextAudioBase64 = regen?.audioBase64
          ?? cachedAudio
          ?? (previous?.adaptedText === item.adaptedText ? previous.audioBase64 : null);

        if (previous && previous.audioBase64 !== nextAudioBase64) {
          audioChanged = true;
        }
        return {
          id: item.id,
          start: item.start,
          end: item.end,
          sourceDuration: item.sourceDuration,
          sourceText: item.sourceText,
          adaptedText: item.adaptedText,
          audioBase64: nextAudioBase64,
          fallbackReason: regen?.fallbackReason ?? previous?.fallbackReason ?? null,
        };
      });

      setSegments(mergedSegments);
      setHistory(data.history);
      setOriginalVolume(data.timeline.originalVolume);
      setDubVolume(data.timeline.dubbedVolume);
      setAutoDuck(data.timeline.autoDuck);

      setAgentLogs((current) => [
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
          prompt: label,
          summary: data.summary,
          mode: data.mode,
          fallbackReason: data.fallbackReason ?? null,
          toolCalls: data.toolCalls,
        },
        ...current,
      ]);

      if ((timingsChanged || audioChanged) && mergedSegments.some((item) => Boolean(item.audioBase64))) {
        const reAligned = await renderDubSegmentsAsWav(mergedSegments, duration);
        if (reAligned) {
          setDubBlob(reAligned, `dub-${targetLanguage.toLowerCase()}-edited.wav`);
        }
      }
    } catch (err) {
      setAgentError(messageFromError(err));
    } finally {
      setAgentBusy(false);
      void refreshHealth();
    }
  };

  const handleRunPrompt = async (promptText: string) => {
    if (segments.length === 0) {
      return;
    }
    await applyAgentResponse(promptText, {
      action: "edit",
      prompt: promptText,
      timeline: toTimelinePayload(segments, originalVolume, dubVolume, autoDuck),
      history,
    });
  };

  const handleUndo = async () => {
    if (segments.length === 0 || history.undo.length === 0) {
      return;
    }
    await applyAgentResponse("Undo last edit", {
      action: "undo",
      timeline: toTimelinePayload(segments, originalVolume, dubVolume, autoDuck),
      history,
    });
  };

  const handleRedo = async () => {
    if (segments.length === 0 || history.redo.length === 0) {
      return;
    }
    await applyAgentResponse("Redo edit", {
      action: "redo",
      timeline: toTimelinePayload(segments, originalVolume, dubVolume, autoDuck),
      history,
    });
  };

  const handleExtract = async () => {
    setError(null);
    setNotice(null);
    setExporting("extract");
    try {
      const wav = await extractAudioAsWav(mediaSource(video));
      downloadBlob(wav, "original-16khz-mono.wav");
      setNotice("Extracted 16 kHz mono PCM WAV.");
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
      setNotice("Exported 48 kHz mixed WAV.");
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
    if (
      typeof MediaRecorder === "undefined" ||
      typeof HTMLCanvasElement.prototype.captureStream !== "function"
    ) {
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
      if (showSubtitlesRef.current) {
        const nowTime = videoElement.currentTime;
        const active = segmentsRef.current.find(
          (item) => nowTime >= item.start && nowTime <= item.end,
        );
        const caption = active
          ? subtitleText(active, showAdaptedSubtitlesRef.current)
          : null;
        if (caption) {
          drawSubtitleOverlay(canvasContext, canvas.width, canvas.height, caption);
        }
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
      setNotice("Exported dubbed video as WebM.");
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

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-zinc-800/90 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-2.5 px-3.5 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:px-6">
          <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start sm:gap-3">
            <div className="flex items-center gap-2 shrink-0">
              <span className="grid h-7 w-7 place-items-center rounded-md bg-amber-400 text-zinc-950">
                <AudioLines className="h-4 w-4" />
              </span>
              <span className="text-sm font-semibold tracking-tight text-white">
                dub<span className="font-normal text-zinc-400">studio</span>
              </span>
            </div>
            <span className="hidden h-4 w-px bg-zinc-800 sm:inline-block" />
            <span
              title={video.name}
              className="max-w-[160px] truncate rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-400 sm:max-w-[220px]"
            >
              {video.name}
            </span>
            {pipelineMode && (
              <span className="hidden rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-amber-300 lg:inline-block">
                {pipelineMode}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-h-[34px] items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1">
              <Languages className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <label htmlFor="target-language" className="sr-only">
                Target language
              </label>
              <select
                id="target-language"
                value={targetLanguage}
                onChange={(event) => setTargetLanguage(event.target.value)}
                disabled={pipelineStage !== null}
                className="bg-transparent text-xs font-medium text-zinc-100 focus:outline-none"
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang} value={lang} className="bg-zinc-900 text-zinc-100">
                    {lang}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setShowUnlockInput((current) => !current)}
              title="Optional unlock code"
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                unlockCode
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden md:inline">{unlockCode ? "Code set" : "Access"}</span>
            </button>

            <button
              type="button"
              disabled={pipelineStage !== null}
              onClick={() => void handleTranscribeAndDub()}
              className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-md bg-amber-400 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-wait disabled:opacity-60 sm:flex-initial"
            >
              {pipelineStage && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span className="truncate">{pipelineStage ?? "Transcribe & Dub"}</span>
            </button>

            <button
              type="button"
              onClick={restoreSamples}
              title="Reset to built-in sample media"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          </div>
        </div>

        {showUnlockInput && (
          <div className="border-t border-zinc-800/80 bg-zinc-900/70 px-3.5 py-2.5 sm:px-6">
            <div className="mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-center">
              <label htmlFor="unlock-code-input" className="text-xs text-zinc-400">
                Server unlock code (only if configured via <code className="font-mono text-zinc-200">DUB_UNLOCK_CODE</code>):
              </label>
              <input
                id="unlock-code-input"
                type="password"
                value={unlockCode}
                onChange={(event) => setUnlockCode(event.target.value)}
                placeholder="Optional passcode"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none sm:w-52"
              />
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-4 px-3.5 py-4 sm:px-6">
        {(error || notice) && (
          <div className="space-y-2">
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
              >
                {error}
              </p>
            )}
            {notice && (
              <p
                role="status"
                className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-200"
              >
                {notice}
              </p>
            )}
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_370px] xl:grid-cols-[minmax(0,1fr)_400px]">
          <section
            aria-labelledby="media-engine-heading"
            className="min-w-0 flex flex-col rounded-xl border border-zinc-800/90 bg-zinc-900/60 shadow-sm"
          >
            <div className="flex flex-col gap-2.5 border-b border-zinc-800 px-3.5 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
              <div className="min-w-0">
                <h1 id="media-engine-heading" className="text-xs font-semibold tracking-wide text-zinc-100 uppercase">
                  Monitor &amp; Audio Mixer
                </h1>
                <p className="text-xs text-zinc-400">
                  Client-side Web Audio ducking, 16 kHz WAV extraction, and WebM export
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-[32px] cursor-pointer items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:text-white">
                  <span>Video</span>
                  <input
                    accept="video/*"
                    aria-label="Choose a video file"
                    className="sr-only"
                    type="file"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) {
                        replaceVideo(file);
                      }
                      event.currentTarget.value = "";
                    }}
                  />
                </label>

                <label className="inline-flex min-h-[32px] cursor-pointer items-center justify-center rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:text-white">
                  <span>Dub WAV</span>
                  <input
                    accept="audio/*"
                    aria-label="Choose a dubbed audio file"
                    className="sr-only"
                    type="file"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) {
                        replaceDub(file);
                      }
                      event.currentTarget.value = "";
                    }}
                  />
                </label>

                <button
                  type="button"
                  onClick={() => setShowSubtitles((current) => !current)}
                  className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                    showSubtitles
                      ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                      : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Captions className="h-3.5 w-3.5" />
                  <span>Subs</span>
                </button>
              </div>
            </div>

            <div className="relative bg-black p-2.5 sm:p-3">
              <div className="relative mx-auto overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-950">
                <video
                  aria-label="Video preview"
                  className="aspect-video max-h-[260px] w-full cursor-pointer bg-black object-contain sm:max-h-[340px] lg:max-h-[380px]"
                  onClick={togglePlayPause}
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

                {showSubtitles && activeSubtitle && (
                  <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex justify-center sm:right-4 sm:bottom-4 sm:left-4">
                    <span className="max-w-[92%] rounded-md bg-zinc-950/85 px-3 py-1.5 text-center text-xs font-medium text-white shadow backdrop-blur-sm sm:text-sm">
                      {activeSubtitle}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-3 flex items-center gap-2.5 px-0.5 sm:gap-3 sm:px-1">
                <button
                  type="button"
                  onClick={togglePlayPause}
                  aria-label={isPlaying ? "Pause video" : "Play video"}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 transition hover:border-zinc-700 hover:bg-zinc-800"
                >
                  {isPlaying ? (
                    <Pause className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" fill="currentColor" />
                  )}
                </button>
                <span className="font-mono text-xs tabular-nums text-zinc-400">
                  {formatTime(currentTime)}
                </span>
                <input
                  aria-label="Seek video"
                  className="studio-range min-w-0 flex-1"
                  disabled={!duration}
                  max={duration || 0}
                  min={0}
                  step={0.01}
                  style={{
                    background: `linear-gradient(to right, #fbbf24 ${progressPct}%, #27272a ${progressPct}%)`,
                  } as CSSProperties}
                  type="range"
                  value={Math.min(currentTime, duration)}
                  onChange={(event) => {
                    const nextTime = Number(event.currentTarget.value);
                    if (videoRef.current) {
                      videoRef.current.currentTime = nextTime;
                      setCurrentTime(nextTime);
                    }
                  }}
                />
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {formatTime(duration)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 border-t border-zinc-800 bg-zinc-950/50 px-3.5 py-3.5 sm:grid-cols-3 sm:items-center sm:gap-4 sm:px-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <button
                    type="button"
                    onClick={() => setOriginalVolume((current) => (current > 0 ? 0 : 0.8))}
                    title={originalVolume > 0 ? "Mute original audio" : "Restore original audio"}
                    className="inline-flex items-center gap-1.5 font-medium text-zinc-300 transition hover:text-white"
                  >
                    {originalVolume === 0 ? (
                      <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>Original</span>
                  </button>
                  <output className="font-mono text-zinc-300">
                    {originalVolume === 0 ? "Muted" : `${Math.round(originalVolume * 100)}%`}
                  </output>
                </div>
                <input
                  aria-label="Original audio volume"
                  className="studio-range w-full accent-zinc-200 bg-zinc-800"
                  max={1}
                  min={0}
                  step={0.01}
                  type="range"
                  value={originalVolume}
                  onChange={(event) => setOriginalVolume(Number(event.currentTarget.value))}
                />
              </div>

              <label className="space-y-1.5">
                <span className="flex items-center justify-between text-xs text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                    <AudioLines className="h-3.5 w-3.5 text-amber-400" />
                    Dub track
                  </span>
                  <output className="font-mono text-zinc-300">
                    {Math.round(dubVolume * 100)}%
                  </output>
                </span>
                <input
                  aria-label="Dub track volume"
                  className="studio-range w-full accent-amber-400 bg-zinc-800"
                  max={1}
                  min={0}
                  step={0.01}
                  type="range"
                  value={dubVolume}
                  onChange={(event) => setDubVolume(Number(event.currentTarget.value))}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2">
                <div>
                  <span className="block text-xs font-medium text-zinc-200">
                    Auto-duck original
                  </span>
                  <span className="block text-[11px] text-zinc-500">
                    Lower source during dub
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={autoDuck}
                  onChange={(event) => setAutoDuck(event.target.checked)}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-amber-400"
                />
              </label>

              <audio aria-label="Dub audio track" className="hidden" preload="auto" ref={dubRef} src={dub.url} />
            </div>

            <div className="flex flex-col gap-3 border-t border-zinc-800 px-3.5 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
              <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-400">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    audioReady ? "bg-emerald-400" : "bg-amber-400"
                  }`}
                />
                <span className="shrink-0">{audioReady ? "Web Audio synced" : "Initializing audio…"}</span>
                <span className="text-zinc-700">·</span>
                <span className="min-w-0 truncate font-mono text-[11px] text-zinc-500" title={dub.name}>
                  {dub.name}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap sm:items-center">
                <button
                  type="button"
                  disabled={exporting !== null}
                  onClick={() => void handleExtract()}
                  className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{exporting === "extract" ? "Extracting…" : "16 kHz WAV"}</span>
                </button>
                <button
                  type="button"
                  disabled={exporting !== null || duration <= 0}
                  onClick={() => void handleWavExport()}
                  className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:text-white disabled:cursor-wait disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{exporting === "wav" ? "Rendering…" : "Mix WAV"}</span>
                </button>
                <button
                  type="button"
                  disabled={exporting !== null || duration <= 0 || !audioReady}
                  onClick={() => void handleWebmExport()}
                  className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-wait disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{exporting === "webm" ? "Recording…" : "Export WebM"}</span>
                </button>
              </div>
            </div>
          </section>

          <AgentPanel
            hasSegments={segments.length > 0}
            busy={agentBusy}
            undoCount={history.undo.length}
            redoCount={history.redo.length}
            evaluation={evaluation}
            logs={agentLogs}
            error={agentError}
            onRunPrompt={handleRunPrompt}
            onUndo={handleUndo}
            onRedo={handleRedo}
          />
        </div>

        <SegmentTimeline
          segments={segments}
          evaluation={evaluation}
          duration={duration}
          currentTime={currentTime}
          selectedSegmentId={selectedSegmentId}
          onSelectSegment={handleSelectSegment}
        />

        {health && (
          <footer className="flex flex-col gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-2.5 text-xs text-zinc-400 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px]">
              <span className="text-zinc-500 uppercase">Runtime</span>
              <span className={health.providers.groq ? "text-emerald-300" : "text-zinc-500"}>
                Groq:{health.providers.groq ? "on" : "demo"}
              </span>
              <span className={health.providers.gemini ? "text-emerald-300" : "text-zinc-500"}>
                Gemini:{health.providers.gemini ? "on" : "demo"}
              </span>
              <span className={health.providers.elevenlabs ? "text-emerald-300" : "text-zinc-500"}>
                ElevenLabs:{health.providers.elevenlabs ? "on" : "demo"}
              </span>
              <span className="text-zinc-700">·</span>
              <span>Storage:{health.storage}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
              <span>{health.telemetry.totalRequests} req</span>
              <span>{health.telemetry.avgLatencyMs} ms avg</span>
              <span>{health.telemetry.charsSynthesized} TTS chars</span>
            </div>
          </footer>
        )}
      </main>
    </div>
  );
}
