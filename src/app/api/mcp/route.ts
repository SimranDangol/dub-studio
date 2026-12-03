import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { checkUnlockCode, clientIp, consumeCredit } from "@/lib/dub/guard";
import { createCreativeMcpServer } from "@/lib/agent/mcp";

export const maxDuration = 10;

const MAX_MCP_BODY_BYTES = 128_000;

function protocolError(message: string, status: number): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  if (!checkUnlockCode(request)) {
    return protocolError("A valid unlock code is required.", 401);
  }
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_MCP_BODY_BYTES) {
    return protocolError("MCP request exceeds the 128 KB limit.", 413);
  }

  try {
    const allowance = await consumeCredit(clientIp(request), "mcp");
    if (!allowance.allowed) {
      return Response.json(
        { jsonrpc: "2.0", error: { code: -32000, message: "MCP request limit reached." }, id: null },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(allowance.retryAfterSeconds),
          },
        },
      );
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: "creative_mcp_rate_limit_error",
      error: error instanceof Error ? error.message : "Unknown storage error",
    }));
    return protocolError("MCP rate limiting is temporarily unavailable.", 503);
  }

  const server = createCreativeMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MAX_MCP_BODY_BYTES,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (error) {
    console.error(JSON.stringify({
      event: "creative_mcp_request_error",
      error: error instanceof Error ? error.message : "Unknown MCP error",
    }));
    return protocolError("MCP request could not be handled.", 500);
  } finally {
    try {
      await server.close();
    } catch (error) {
      console.error(JSON.stringify({
        event: "creative_mcp_close_error",
        error: error instanceof Error ? error.message : "Unknown MCP close error",
      }));
    }
  }
}

export function GET(): Response {
  return protocolError("Use POST for Streamable HTTP MCP requests.", 405);
}
