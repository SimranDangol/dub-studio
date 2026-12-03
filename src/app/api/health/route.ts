import { getRuntimeCapabilities, getTelemetrySummary } from "@/lib/telemetry";

export function GET() {
  return Response.json(
    {
      status: "ok",
      ...getRuntimeCapabilities(),
      telemetry: getTelemetrySummary(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
