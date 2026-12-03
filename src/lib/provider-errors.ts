export function providerHttpError(
  provider: string,
  apiKeyName: string,
  status: number,
): Error {
  if (status === 401) {
    return new Error(`${provider} rejected the API key (HTTP 401). Check ${apiKeyName}.`);
  }
  if (status === 403) {
    return new Error(
      `${provider} denied the request (HTTP 403). Check ${apiKeyName} permissions and account billing.`,
    );
  }
  if (status === 429) {
    return new Error(
      `${provider} API quota or rate limit reached (HTTP 429). Check ${apiKeyName} quota and billing, or wait before retrying.`,
    );
  }
  if (status >= 500) {
    return new Error(`${provider} is temporarily unavailable (HTTP ${status}). Try again later.`);
  }
  return new Error(`${provider} request failed (HTTP ${status}).`);
}
