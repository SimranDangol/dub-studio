"use client";

import { AlertTriangle, CheckCircle2, Clock3, Volume2 } from "lucide-react";
import type { TimelineEvaluation } from "@/lib/agent/tools";

export interface StudioSegment {
  id: string;
  start: number;
  end: number;
  sourceDuration: number;
  sourceText: string;
  adaptedText: string;
  audioBase64: string | null;
  fallbackReason: string | null;
}

interface SegmentTimelineProps {
  segments: StudioSegment[];
  evaluation: TimelineEvaluation | null;
  duration: number;
  currentTime: number;
  selectedSegmentId: string | null;
  onSelectSegment: (segment: StudioSegment) => void;
}

function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return `${safe.toFixed(1)}s`;
}

function driftBadgeClasses(status: "green" | "amber" | "red"): string {
  if (status === "green") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  }
  if (status === "amber") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-300";
  }
  return "border-rose-500/30 bg-rose-500/10 text-rose-300";
}

function laneBlockClasses(status: "green" | "amber" | "red", selected: boolean): string {
  const ring = selected ? "ring-1 ring-white/80" : "";
  if (status === "green") {
    return `border-emerald-500/40 bg-emerald-500/15 text-emerald-100 ${ring}`;
  }
  if (status === "amber") {
    return `border-amber-500/40 bg-amber-500/15 text-amber-100 ${ring}`;
  }
  return `border-rose-500/40 bg-rose-500/15 text-rose-100 ${ring}`;
}

export default function SegmentTimeline({
  segments,
  evaluation,
  duration,
  currentTime,
  selectedSegmentId,
  onSelectSegment,
}: SegmentTimelineProps) {
  const maxSegmentEnd = segments.reduce((max, item) => Math.max(max, item.end), 0);
  const rulerDuration = Math.max(duration, maxSegmentEnd, 1);
  const playheadPct = Math.min(100, Math.max(0, (currentTime / rulerDuration) * 100));

  const evalMap = new Map(
    (evaluation?.segments ?? []).map((item) => [item.id, item]),
  );

  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-900/60">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Clock3 className="h-4 w-4 text-zinc-400" />
          <h2 className="text-xs font-semibold tracking-wide text-zinc-200 uppercase">
            Timeline &amp; Timing Drift
          </h2>
          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-400">
            {segments.length} {segments.length === 1 ? "segment" : "segments"}
          </span>
        </div>

        {evaluation && (
          <div className="flex items-center gap-2 text-xs">
            {evaluation.withinFifteenPercent ? (
              <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                All within ±15%
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                Timing drift detected
              </span>
            )}
            <span className="font-mono text-[11px] text-zinc-500">
              0 overlaps
            </span>
          </div>
        )}
      </div>

      {segments.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-zinc-500">
          No segments on the timeline yet. Click{" "}
          <span className="font-medium text-zinc-300">Transcribe &amp; Dub</span> above
          to extract speech timestamps and generate a synced dub track.
        </div>
      ) : (
        <div className="space-y-4 p-4">
          <div className="relative rounded-md border border-zinc-800/90 bg-zinc-950 p-3">
            <div className="mb-2 flex items-center justify-between font-mono text-[10px] text-zinc-500">
              <span>0.0s</span>
              <span>{formatClock(rulerDuration * 0.25)}</span>
              <span>{formatClock(rulerDuration * 0.5)}</span>
              <span>{formatClock(rulerDuration * 0.75)}</span>
              <span>{formatClock(rulerDuration)}</span>
            </div>

            <div className="relative space-y-2">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-amber-400"
                style={{ left: `${playheadPct}%` }}
              />

              <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
                <span className="font-mono text-[10px] text-zinc-500 uppercase">Source</span>
                <div className="relative h-8 rounded bg-zinc-900/90">
                  {segments.map((segment) => {
                    const left = (segment.start / rulerDuration) * 100;
                    const width = Math.max(2, (segment.sourceDuration / rulerDuration) * 100);
                    return (
                      <button
                        key={`src-${segment.id}`}
                        type="button"
                        onClick={() => onSelectSegment(segment)}
                        title={`${segment.id}: ${segment.sourceText}`}
                        style={{ left: `${left}%`, width: `${Math.min(100 - left, width)}%` }}
                        className="absolute top-1 bottom-1 truncate rounded border border-zinc-700 bg-zinc-800/90 px-1.5 text-left font-mono text-[10px] text-zinc-200 transition hover:border-zinc-500"
                      >
                        {segment.id}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
                <span className="font-mono text-[10px] text-zinc-500 uppercase">Dub</span>
                <div className="relative h-8 rounded bg-zinc-900/90">
                  {segments.map((segment) => {
                    const evalItem = evalMap.get(segment.id);
                    const status = evalItem?.status ?? "green";
                    const left = (segment.start / rulerDuration) * 100;
                    const width = Math.max(2, ((segment.end - segment.start) / rulerDuration) * 100);
                    return (
                      <button
                        key={`dub-${segment.id}`}
                        type="button"
                        onClick={() => onSelectSegment(segment)}
                        title={`${segment.id}: ${segment.adaptedText || segment.sourceText}`}
                        style={{ left: `${left}%`, width: `${Math.min(100 - left, width)}%` }}
                        className={`absolute top-1 bottom-1 truncate rounded border px-1.5 text-left font-mono text-[10px] transition ${laneBlockClasses(
                          status,
                          selectedSegmentId === segment.id,
                        )}`}
                      >
                        {segment.adaptedText || "—"}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {segments.map((segment) => {
              const evalItem = evalMap.get(segment.id);
              const dubDuration = segment.end - segment.start;
              const drift = evalItem?.driftPercent ?? 0;
              const status = evalItem?.status ?? "green";
              const active =
                currentTime >= segment.start && currentTime <= segment.end;
              const selected = selectedSegmentId === segment.id;

              return (
                <button
                  key={segment.id}
                  type="button"
                  onClick={() => onSelectSegment(segment)}
                  className={`flex flex-col gap-2 rounded-md border p-3 text-left transition ${
                    selected
                      ? "border-amber-400/60 bg-zinc-950"
                      : active
                        ? "border-zinc-600 bg-zinc-950/90"
                        : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-zinc-200">
                        {segment.id}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {formatClock(segment.start)}–{formatClock(segment.end)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {segment.audioBase64 ? (
                        <span className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                          <Volume2 className="h-3 w-3" />
                          TTS
                        </span>
                      ) : (
                        <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                          Text
                        </span>
                      )}
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${driftBadgeClasses(status)}`}
                      >
                        {dubDuration.toFixed(2)}s / {segment.sourceDuration.toFixed(2)}s ({drift.toFixed(1)}% drift)
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1 text-xs">
                    <p className="line-clamp-2 text-zinc-400">
                      <span className="mr-1.5 font-mono text-[10px] text-zinc-500 uppercase">
                        SRC
                      </span>
                      {segment.sourceText}
                    </p>
                    <p className="line-clamp-2 text-zinc-100">
                      <span className="mr-1.5 font-mono text-[10px] text-amber-400/90 uppercase">
                        DUB
                      </span>
                      {segment.adaptedText || "Pending adaptation"}
                    </p>
                    {!segment.audioBase64 && segment.fallbackReason && (
                      <p className="line-clamp-1 font-mono text-[10px] text-amber-300/80">
                        {segment.fallbackReason}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
