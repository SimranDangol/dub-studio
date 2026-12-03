"use client";

import {
  Check,
  Copy,
  Redo2,
  Send,
  Terminal,
  Undo2,
  Wrench,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { CreativeToolCall, TimelineEvaluation } from "@/lib/agent/tools";

export interface AgentLogEntry {
  id: string;
  prompt: string;
  summary: string;
  mode: "provider" | "demo" | "local";
  fallbackReason: string | null;
  toolCalls: CreativeToolCall[];
}

interface AgentPanelProps {
  hasSegments: boolean;
  busy: boolean;
  undoCount: number;
  redoCount: number;
  evaluation: TimelineEvaluation | null;
  logs: AgentLogEntry[];
  error: string | null;
  onRunPrompt: (prompt: string) => Promise<void>;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
}

const QUICK_PROMPTS = [
  "Make segment 1 shorter by 15%",
  "Lower original volume to 25%",
  "Shift segment 1 by +0.2s",
  "Evaluate timeline",
];

export default function AgentPanel({
  hasSegments,
  busy,
  undoCount,
  redoCount,
  evaluation,
  logs,
  error,
  onRunPrompt,
  onUndo,
  onRedo,
}: AgentPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [copiedMcp, setCopiedMcp] = useState(false);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || busy || !hasSegments) {
      return;
    }
    void onRunPrompt(trimmed).then(() => {
      setPrompt("");
    });
  };

  const copyMcpEndpoint = async () => {
    if (typeof window === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/api/mcp`);
      setCopiedMcp(true);
      window.setTimeout(() => setCopiedMcp(false), 1_500);
    } catch {
      // Clipboard access can be denied in non-secure contexts; ignore silently.
    }
  };

  return (
    <aside className="flex flex-col rounded-lg border border-zinc-800 bg-zinc-900/60">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-amber-400" />
          <div>
            <h2 className="text-xs font-semibold tracking-wide text-zinc-100 uppercase">
              Creative Agent
            </h2>
            <p className="text-[11px] text-zinc-500">
              Natural-language timeline &amp; mix edits
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy || undoCount === 0}
            onClick={() => void onUndo()}
            title="Undo last timeline edit"
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>{undoCount}</span>
          </button>
          <button
            type="button"
            disabled={busy || redoCount === 0}
            onClick={() => void onRedo()}
            title="Redo timeline edit"
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Redo2 className="h-3.5 w-3.5" />
            <span>{redoCount}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <form onSubmit={handleSubmit} className="space-y-2">
          <label htmlFor="agent-prompt" className="sr-only">
            Agent instruction
          </label>
          <div className="flex gap-2">
            <input
              id="agent-prompt"
              type="text"
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              disabled={!hasSegments || busy}
              placeholder={
                hasSegments
                  ? "e.g. Make segment 1 shorter by 15%"
                  : "Transcribe a clip first to edit segments"
              }
              className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-400/60 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!hasSegments || busy || prompt.trim().length === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{busy ? "Running" : "Apply"}</span>
            </button>
          </div>
        </form>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={!hasSegments || busy}
              onClick={() => void onRunPrompt(suggestion)}
              className="rounded border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11px] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {suggestion}
            </button>
          ))}
        </div>

        {error && (
          <p
            role="alert"
            className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200"
          >
            {error}
          </p>
        )}

        <div className="flex-1 space-y-2 overflow-y-auto rounded-md border border-zinc-800/80 bg-zinc-950 p-3 min-h-[190px] max-h-[290px]">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span className="font-mono uppercase">Tool Execution Log</span>
            {evaluation && (
              <span className="font-mono text-zinc-400">
                {evaluation.segments.filter((item) => item.status === "green").length}/
                {evaluation.segmentCount} green
              </span>
            )}
          </div>

          {logs.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-600">
              Tool calls, timing checks, and provider/demo fallback status appear here.
            </p>
          ) : (
            <div className="space-y-2.5">
              {logs.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded border border-zinc-800/90 bg-zinc-900/70 p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-zinc-200">
                      {entry.prompt}
                    </span>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                        entry.mode === "provider"
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : entry.mode === "demo"
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                            : "border-zinc-700 bg-zinc-800 text-zinc-300"
                      }`}
                    >
                      {entry.mode}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-400">{entry.summary}</p>
                  {entry.fallbackReason && (
                    <p className="mt-1 text-[11px] text-amber-300/90">
                      Fallback: {entry.fallbackReason}
                    </p>
                  )}
                  {entry.toolCalls.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {entry.toolCalls.map((call, idx) => (
                        <pre
                          key={`${entry.id}-call-${idx}`}
                          className="overflow-x-auto rounded bg-zinc-950 px-2 py-1 font-mono text-[10px] text-zinc-300"
                        >
                          {call.name}({JSON.stringify(call.arguments)})
                        </pre>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2 text-zinc-400">
            <Terminal className="h-3.5 w-3.5 text-zinc-500" />
            <span className="font-mono">POST /api/mcp</span>
            <span className="hidden text-zinc-600 sm:inline">· 5 tools</span>
          </div>
          <button
            type="button"
            onClick={() => void copyMcpEndpoint()}
            className="inline-flex items-center gap-1 rounded border border-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:text-white"
          >
            {copiedMcp ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copy URL</span>
              </>
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}
