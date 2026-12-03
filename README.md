# Dub Studio

A browser-first workspace for translating and dubbing video. Built with Next.js App Router, TypeScript, and Tailwind CSS.

## Getting started

```bash
npm install
Copy-Item .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Provider credentials are optional for the initial Studio shell; configure them in `.env.local` as later pipeline features are added.

## Browser media engine

The Studio starts with `public/samples/video-project.mp4` and a sample dub track from `public/samples/`; you can also load local video and audio files. Playback routes both tracks through the Web Audio API, keeps the dub aligned to video seeking, and automatically lowers the original track while the dub is playing.

- **Extract 16 kHz WAV** decodes the selected video's audio in the browser, converts it to mono at 16 kHz, and downloads a PCM WAV.
- **Export mix WAV** renders the original and dubbed tracks with their current levels and ducking in an `OfflineAudioContext`.
- **Export video WebM** records the video canvas and processed mixer output using `MediaRecorder`.

All media processing and exports stay in the browser. WebM export requires a browser with `MediaRecorder`, canvas capture, and Web Audio support.

## Health check and telemetry

`GET /api/health` returns `{ "status": "ok", "providers": { ... }, "storage": "redis" | "memory", "telemetry": { ... } }` without exposing secrets. API routes (`/api/transcribe`, `/api/jobs/[jobId]`, `/api/agent`, `/api/mcp`) emit structured JSON telemetry (`latencyMs`, `mode`, `charsUsed`, `segmentCount`, `withinFifteenPercent`, `fallbackReason`).

## Transcription and dubbing API

- `POST /api/transcribe` accepts multipart form data with an `audio` field containing a mono, 16 kHz, 16-bit PCM WAV. Clips are limited to 45 seconds and 1.5 MB. With `GROQ_API_KEY`, it uses Groq Whisper (`whisper-large-v3-turbo`) for timestamped segments; without a working key it returns an explicitly labeled demo transcript.
- `POST /api/jobs/dub` accepts JSON shaped like `{ "targetLanguage": "Spanish", "segments": [{ "id": "1", "start": 0, "end": 2.5, "text": "Hello there." }] }` and returns `202` with a `jobId`, `pollUrl`, and `advanceUrl`.
- `POST /api/jobs/[jobId]` advances one bounded pipeline step: Gemini duration-aware translation, then one ElevenLabs audio segment per request. `GET /api/jobs/[jobId]` reads job status without side effects. Completed segments include base64 MP3 audio. Missing or unavailable providers produce explicit demo fallback metadata rather than hiding the fallback.

The public limits are 10 transcription requests and 5 dubbing jobs per IP per hour. Clips are capped at 45 seconds and dubbing jobs at 8 non-overlapping segments. Set `DUB_UNLOCK_CODE` to require the matching `x-dub-unlock-code` request header. Configure `GROQ_API_KEY`, `GEMINI_API_KEY`, and `ELEVENLABS_API_KEY` plus `ELEVENLABS_VOICE_ID` to enable providers.

Rate limits and job state use Upstash Redis when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured. Without Redis they use in-memory state, suitable for local/single-process development only; configure Redis for reliable polling on serverless deployments. A partially configured Redis connection fails explicitly rather than silently bypassing limits.

## Creative agent and MCP

- `POST /api/agent` accepts `{ "prompt": "make segment 1 shorter", "timeline": { "segments": [{ "id": "segment-1", "start": 0, "end": 2, "sourceDuration": 2, "sourceText": "Hello", "adaptedText": "Hola" }], "originalVolume": 0.8, "dubbedVolume": 1, "autoDuck": true } }`. It returns a validated timeline patch, timing evaluation, and undo/redo snapshots. Send `action: "undo"` or `"redo"` with the current timeline and returned history to navigate snapshots.
- Gemini selects among `adapt_segment_duration`, `regenerate_segment`, `shift_segment`, `set_mix_levels`, and `evaluate_timeline`. If Gemini is unavailable, supported basic edits use an explicitly labeled deterministic demo planner.
- `POST /api/mcp` implements stateless Streamable HTTP MCP. Its five tools accept a timeline and return a validated updated timeline or timing evaluation. Use `tools/list` to inspect available tools and `tools/call` to invoke one.

The creative agent is limited to 20 requests per IP per hour and MCP to 120 requests per IP per hour. Timeline/history state is passed by the caller, so undo/redo does not depend on server memory. The optional `DUB_UNLOCK_CODE` applies to agent requests and MCP requests.

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- Zod, Lucide React, and the Model Context Protocol SDK
- Vitest and the Vite React plugin for unit and evaluation tests (`npm test`, `npm run eval`)

## Deploying on Vercel (Free Tier)

1. Import the repository on Vercel and set the root directory to the Next.js project root.
2. Add environment variables from `.env.example`:
   - `GROQ_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (recommended on serverless for persistent job state and per-IP rate limiting)
   - Optional `DUB_UNLOCK_CODE` to gate live provider runs behind a passcode header (`x-dub-unlock-code`)
3. Browser-side 16 kHz WAV extraction keeps `/api/transcribe` payloads under 1.5 MB, stepped job execution avoids serverless timeouts, and browser Web Audio / Canvas `MediaRecorder` handles mixing and `.wav` / `.webm` exports with zero server-side `ffmpeg`.
