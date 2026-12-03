import { randomUUID } from "node:crypto";
import { DubJobSchema, type DubJob } from "./schema";

const JOB_TTL_SECONDS = 60 * 60;
const redisUrl = () => process.env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, "");
const redisToken = () => process.env.UPSTASH_REDIS_REST_TOKEN;
const inMemoryJobs = new Map<string, { job: DubJob; expiresAt: number }>();
const inMemoryLocks = new Set<string>();

async function redisCommand(command: unknown[]): Promise<unknown> {
  const url = redisUrl();
  const token = redisToken();
  if (!url || !token) {
    throw new Error("Redis storage is not configured.");
  }

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
    signal: AbortSignal.timeout(1_500),
  });
  if (!response.ok) {
    throw new Error(`Redis request failed (${response.status}).`);
  }
  const result = (await response.json()) as { result?: unknown; error?: string };
  if (result.error) {
    throw new Error(`Redis command failed: ${result.error}`);
  }
  return result.result;
}

export function isRedisConfigured(): boolean {
  const hasUrl = Boolean(redisUrl());
  const hasToken = Boolean(redisToken());
  if (hasUrl !== hasToken) {
    throw new Error("Both Upstash Redis REST URL and token must be configured.");
  }
  return hasUrl;
}

export async function saveDubJob(job: DubJob): Promise<void> {
  const validatedJob = DubJobSchema.parse(job);
  if (isRedisConfigured()) {
    await redisCommand([
      "SET",
      `dub:job:${job.id}`,
      JSON.stringify(validatedJob),
      "EX",
      JOB_TTL_SECONDS,
    ]);
    return;
  }

  const now = Date.now();
  if (inMemoryJobs.size > 1_000) {
    for (const [id, entry] of inMemoryJobs) {
      if (entry.expiresAt <= now) {
        inMemoryJobs.delete(id);
      }
    }
  }
  inMemoryJobs.set(job.id, {
    job: validatedJob,
    expiresAt: now + JOB_TTL_SECONDS * 1_000,
  });
}

export async function loadDubJob(id: string): Promise<DubJob | null> {
  if (isRedisConfigured()) {
    const result = await redisCommand(["GET", `dub:job:${id}`]);
    if (result === null) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(result));
    } catch {
      throw new Error("Stored dubbing job data is invalid JSON.");
    }
    return DubJobSchema.parse(parsed);
  }

  const entry = inMemoryJobs.get(id);
  if (!entry) {
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    inMemoryJobs.delete(id);
    return null;
  }
  return entry.job;
}

export async function acquireDubJobLock(id: string): Promise<string | null> {
  const token = randomUUID();
  if (isRedisConfigured()) {
    const result = await redisCommand([
      "SET",
      `dub:job-lock:${id}`,
      token,
      "EX",
      30,
      "NX",
    ]);
    return result === "OK" ? token : null;
  }

  if (inMemoryLocks.has(id)) {
    return null;
  }
  inMemoryLocks.add(id);
  return token;
}

export async function releaseDubJobLock(id: string, token: string): Promise<void> {
  if (isRedisConfigured()) {
    await redisCommand([
      "EVAL",
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
      1,
      `dub:job-lock:${id}`,
      token,
    ]);
    return;
  }
  inMemoryLocks.delete(id);
}
