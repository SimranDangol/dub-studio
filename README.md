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

The Studio includes generated demo clips in `public/samples/` and lets you load local video and audio files. Playback routes both tracks through the Web Audio API, keeps the dub aligned to video seeking, and automatically lowers the original track while the dub is playing.

- **Extract 16 kHz WAV** decodes the selected video's audio in the browser, converts it to mono at 16 kHz, and downloads a PCM WAV.
- **Export mix WAV** renders the original and dubbed tracks with their current levels and ducking in an `OfflineAudioContext`.
- **Export video WebM** records the video canvas and processed mixer output using `MediaRecorder`.

All media processing and exports stay in the browser. WebM export requires a browser with `MediaRecorder`, canvas capture, and Web Audio support.

## Health check

`GET /api/health` returns `{ "status": "ok" }`.

## Transcription and dubbing API

- `POST /api/transcribe` accepts multipart form data with an `audio` field containing a mono, 16 kHz, 16-bit PCM WAV. Clips are limited to 45 seconds and 1.5 MB. With `GROQ_API_KEY`, it uses Groq Whisper (`whisper-large-v3-turbo`) for timestamped segments; without a working key it returns an explicitly labeled demo transcript.
- `POST /api/jobs/dub` accepts JSON shaped like `{ "targetLanguage": "Spanish", "segments": [{ "id": "1", "start": 0, "end": 2.5, "text": "Hello there." }] }` and returns `202` with a `jobId`, `pollUrl`, and `advanceUrl`.
- `POST /api/jobs/[jobId]` advances one bounded pipeline step: Gemini duration-aware translation, then one ElevenLabs audio segment per request. `GET /api/jobs/[jobId]` reads job status without side effects. Completed segments include base64 MP3 audio. Missing or unavailable providers produce explicit demo fallback metadata rather than hiding the fallback.

The public limits are 10 transcription requests and 5 dubbing jobs per IP per hour. Clips are capped at 45 seconds and dubbing jobs at 8 non-overlapping segments. Set `DUB_UNLOCK_CODE` to require the matching `x-dub-unlock-code` request header. Configure `GROQ_API_KEY`, `GEMINI_API_KEY`, and `ELEVENLABS_API_KEY` plus `ELEVENLABS_VOICE_ID` to enable providers.

Rate limits and job state use Upstash Redis when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured. Without Redis they use in-memory state, suitable for local/single-process development only; configure Redis for reliable polling on serverless deployments. A partially configured Redis connection fails explicitly rather than silently bypassing limits.

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- Zod, Lucide React, and the Model Context Protocol SDK
- Vitest and the Vite React plugin for unit and evaluation tests (`npm test`)
