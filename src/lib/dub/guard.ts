import { createHash, timingSafeEqual } from "node:crypto";

const WINDOW_SECONDS = 60 * 60;
const LIMITS = {
  transcribe: 10,
  dub: 5,
  agent: 20,
  mcp: 120,
} as const;

type Action = keyof typeof LIMITS;
type WindowEntry = { count: number; resetAt: number };

const inMemoryCounters = new Map<string, WindowEntry>();
const redisUrl = () => process.env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, "");
const redisToken = () => process.env.UPSTASH_REDIS_REST_TOKEN;

function redisConfigured(): boolean {
  const hasUrl = Boolean(redisUrl());
  const hasToken = Boolean(redisToken());
  if (hasUrl !== hasToken) {
    throw new Error("Both Upstash Redis REST URL and token must be configured.");
  }
  return hasUrl;
}

async function redisIncrement(key: string): Promise<number> {
  const response = await fetch(redisUrl()!, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redisToken()!}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      "EVAL",
      "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; return count",
      1,
      key,
      WINDOW_SECONDS,
    ]),
    cache: "no-store",
    signal: AbortSignal.timeout(1_500),
  });
  if (!response.ok) {
    throw new Error(`Rate-limit storage failed (${response.status}).`);
  }
  const result = (await response.json()) as { result?: unknown; error?: string };
  if (result.error || typeof result.result !== "number") {
    throw new Error("Rate-limit storage returned an invalid response.");
  }
  return result.result;
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const forwardedAddresses = forwarded?.split(",").map((address) => address.trim()).filter(Boolean);
  const ip = request.headers.get("x-real-ip")?.trim()
    || forwardedAddresses?.[forwardedAddresses.length - 1]
    || "unknown";
  return createHash("sha256").update(ip).digest("hex");
}

export async function consumeCredit(
  clientKey: string,
  action: Action,
): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const limit = LIMITS[action];
  const now = Date.now();
  const windowId = Math.floor(now / (WINDOW_SECONDS * 1_000));
  const resetAt = (windowId + 1) * WINDOW_SECONDS * 1_000;
  const key = `dub:limit:${action}:${windowId}:${clientKey}`;
  let count: number;

  if (redisConfigured()) {
    count = await redisIncrement(key);
  } else {
    const entry = inMemoryCounters.get(key);
    count = entry && entry.resetAt > now ? entry.count + 1 : 1;
    inMemoryCounters.set(key, { count, resetAt });
    if (inMemoryCounters.size > 10_000) {
      for (const [storedKey, storedEntry] of inMemoryCounters) {
        if (storedEntry.resetAt <= now) {
          inMemoryCounters.delete(storedKey);
        }
      }
    }
  }

  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1_000)),
  };
}

export function checkUnlockCode(request: Request): boolean {
  const expected = process.env.DUB_UNLOCK_CODE;
  if (!expected) {
    return true;
  }
  const supplied = request.headers.get("x-dub-unlock-code") ?? "";
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length
    && timingSafeEqual(expectedBytes, suppliedBytes);
}
