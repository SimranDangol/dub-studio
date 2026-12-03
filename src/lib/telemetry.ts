export type TelemetryRoute =
  | "/api/transcribe"
  | "/api/jobs/[jobId]"
  | "/api/agent"
  | "/api/mcp";

export type TelemetryEventInput = {
  event: string;
  route: TelemetryRoute;
  mode: "provider" | "demo" | "mixed" | "local";
  latencyMs: number;
  status: number;
  charsUsed?: number;
  segmentCount?: number;
  withinFifteenPercent?: boolean;
  fallbackReason?: string | null;
};

export type TelemetryRecord = TelemetryEventInput & {
  timestamp: string;
};

export type TelemetrySummary = {
  totalRequests: number;
  providerRequests: number;
  demoOrMixedFallbacks: number;
  errorCount: number;
  avgLatencyMs: number;
  charsSynthesized: number;
  recentEvents: TelemetryRecord[];
};

const MAX_RECENT_EVENTS = 50;
const recentEvents: TelemetryRecord[] = [];
let totalRequests = 0;
let providerRequests = 0;
let demoOrMixedFallbacks = 0;
let errorCount = 0;
let totalLatencyMs = 0;
let charsSynthesized = 0;

export function recordTelemetryEvent(input: TelemetryEventInput): TelemetryRecord {
  const safeLatency = Number.isFinite(input.latencyMs) && input.latencyMs >= 0
    ? Math.round(input.latencyMs)
    : 0;
  const safeChars = typeof input.charsUsed === "number" && Number.isFinite(input.charsUsed) && input.charsUsed > 0
    ? Math.round(input.charsUsed)
    : 0;

  const record: TelemetryRecord = {
    timestamp: new Date().toISOString(),
    event: input.event,
    route: input.route,
    mode: input.mode,
    latencyMs: safeLatency,
    status: input.status,
    ...(safeChars > 0 ? { charsUsed: safeChars } : {}),
    ...(input.segmentCount !== undefined ? { segmentCount: input.segmentCount } : {}),
    ...(input.withinFifteenPercent !== undefined
      ? { withinFifteenPercent: input.withinFifteenPercent }
      : {}),
    ...(input.fallbackReason ? { fallbackReason: input.fallbackReason } : {}),
  };

  totalRequests += 1;
  totalLatencyMs += safeLatency;
  charsSynthesized += safeChars;
  if (input.mode === "provider") {
    providerRequests += 1;
  } else if (input.mode === "demo" || input.mode === "mixed") {
    demoOrMixedFallbacks += 1;
  }
  if (input.status >= 400) {
    errorCount += 1;
  }

  recentEvents.unshift(record);
  if (recentEvents.length > MAX_RECENT_EVENTS) {
    recentEvents.length = MAX_RECENT_EVENTS;
  }

  const serialized = JSON.stringify(record);
  if (input.status >= 500) {
    console.error(serialized);
  } else {
    console.info(serialized);
  }

  return record;
}

export function getTelemetrySummary(): TelemetrySummary {
  return {
    totalRequests,
    providerRequests,
    demoOrMixedFallbacks,
    errorCount,
    avgLatencyMs: totalRequests > 0 ? Math.round(totalLatencyMs / totalRequests) : 0,
    charsSynthesized,
    recentEvents: [...recentEvents],
  };
}

export function getRuntimeCapabilities() {
  const hasRedisUrl = Boolean(process.env.UPSTASH_REDIS_REST_URL);
  const hasRedisToken = Boolean(process.env.UPSTASH_REDIS_REST_TOKEN);
  return {
    providers: {
      groq: Boolean(process.env.GROQ_API_KEY),
      gemini: Boolean(process.env.GEMINI_API_KEY),
      elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID),
    },
    storage: hasRedisUrl && hasRedisToken
      ? "redis"
      : hasRedisUrl || hasRedisToken
        ? "misconfigured"
        : "memory",
    unlockProtected: Boolean(process.env.DUB_UNLOCK_CODE),
  };
}

export function resetTelemetryForTests(): void {
  recentEvents.length = 0;
  totalRequests = 0;
  providerRequests = 0;
  demoOrMixedFallbacks = 0;
  errorCount = 0;
  totalLatencyMs = 0;
  charsSynthesized = 0;
}
