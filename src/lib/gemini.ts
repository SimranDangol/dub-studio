import { providerHttpError } from "./provider-errors";

export const GEMINI_FLASH_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3-flash-preview",
] as const;

const RETRYABLE_STATUSES = new Set([404, 429, 503]);
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 8_500;

export function getGeminiModelCandidates(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  const list = configured
    ? [configured, ...GEMINI_FLASH_MODELS]
    : [...GEMINI_FLASH_MODELS];
  return Array.from(new Set(list)).slice(0, MAX_ATTEMPTS);
}

export async function callGeminiGenerateContent(
  apiKey: string,
  body: Record<string, unknown>,
  errorLabel: string,
): Promise<unknown> {
  const candidates = getGeminiModelCandidates();
  let lastError: Error | null = null;

  for (let index = 0; index < candidates.length; index += 1) {
    const model = candidates[index];
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          cache: "no-store",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );

      if (response.ok) {
        return response.json();
      }

      lastError = providerHttpError(errorLabel, "GEMINI_API_KEY", response.status);
      if (!RETRYABLE_STATUSES.has(response.status) || index === candidates.length - 1) {
        break;
      }
    } catch (error) {
      lastError = error instanceof Error
        ? error
        : new Error(`${errorLabel} request failed.`);
      if (index === candidates.length - 1) {
        break;
      }
    }
  }

  throw lastError ?? new Error(`${errorLabel} request failed.`);
}
