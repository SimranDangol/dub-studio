# Dub Studio

A browser-first workspace for translating and dubbing video. Built with Next.js App Router, TypeScript, and Tailwind CSS.

## Getting started

```powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
```

Use Node.js 24 and npm, matching the CI runtime.

Open [http://localhost:3000](http://localhost:3000). Without provider credentials, the Studio shell and sample preview still work, but pipeline steps that require unavailable providers use clearly labeled demo or mixed fallbacks.

## Step-by-step: transcribe and dub a video

1. Load a video with **Video**, or start with the built-in sample. The original video is read locally by your browser.
2. Choose a target language. Changing this menu does not start translation by itself.
3. Click **Transcribe & Dub** and wait for the pipeline to finish:
   - Your browser extracts mono, 16 kHz PCM WAV audio.
   - Groq Whisper transcribes speech into timestamped segments.
   - Gemini translates the segments into the selected language.
   - ElevenLabs generates speech for each translated segment when configured.
4. Review the timeline: **SRC** is the source transcript and **DUB** is the adapted text. **Subs** toggles captions over the video. The initial sample shows original English captions until a dubbing run completes; afterward, captions show the generated target-language text.
5. Adjust the original/dub volume and auto-ducking. Use **16 kHz WAV** to extract source audio, **Mix WAV** to export the current audio mix, or **Export WebM** to record video with processed audio and visible captions.

The sample timeline is a preview, not a completed dubbing job. It contains Spanish sample text in the timeline. A real translation is generated only when you run **Transcribe & Dub**.

## Video, audio, and usage limits

- Dubbing supports clips up to **45 seconds**.
- The extracted audio sent to `/api/transcribe` must be at most **1.5 MB**, mono, 16 kHz, and 16-bit PCM WAV. The 45-second limit is designed to fit under the upload cap.
- If a video is longer than 45 seconds, the Studio displays its duration and asks the user to trim it before extraction, so no audio upload or dubbing job is started. The API independently rejects direct over-limit calls with HTTP `413` and a trim instruction, before calling Groq or consuming a transcription credit.
- A dubbing job accepts **1–8 non-overlapping segments**. Groq transcription output is consolidated to at most eight segments.
- The original video is processed locally; the server receives the extracted WAV, not the original video file. Browser codec support and available memory still affect which local videos can be played.
- **Dub Studio's own limits** (separate from provider quotas): per IP, 10 transcription requests and 5 dubbing jobs per hour; the creative agent allows 20 requests per hour and MCP allows 120 requests per hour.

The file picker accepts browser-supported video and audio formats. WebM export requires Web Audio, canvas capture, and `MediaRecorder` support in the browser.

## Provider setup and fallback behavior

Copy `.env.example` to `.env.local`, add the credentials you need, and restart the development server after changing them:

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Groq Whisper transcription |
| `GEMINI_API_KEY` | Gemini translation and creative-agent planning |
| `ELEVENLABS_API_KEY` | Speech synthesis |
| `ELEVENLABS_VOICE_ID` | ElevenLabs voice used for synthesis |
| `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` | Persistent serverless job state and rate limits |
| `DUB_UNLOCK_CODE` | Optional passcode required by API routes |

Free-tier API keys are fine when the provider enables API access for your account; Dub Studio does not require paid provider plans. Groq, Gemini, and ElevenLabs each have separate account/model quotas and rate limits, independent of Dub Studio's limits above. Exact free-tier amounts and reset times vary by provider and account and can change, so this README does not promise fixed provider quotas. Dub Studio does not read or display remaining provider quota; it reports the provider and key name when a quota/rate-limit response is received. Check that provider's account dashboard for remaining usage.

Never commit `.env` or `.env.local`. When providers are missing, unavailable, or time out:

- Groq failure returns a clearly labeled demo transcript. A 429 includes a visible message that the Groq API quota or rate limit was reached and names `GROQ_API_KEY`.
- Gemini translation failure returns labeled demo adaptation. A 429 names the Gemini quota/rate limit and `GEMINI_API_KEY`; the job may complete, but the demo text is not a real translation and no speech is generated for it.
- ElevenLabs failure leaves translated text available but may omit generated audio for affected segments. A 429 identifies the ElevenLabs quota/rate limit and `ELEVENLABS_API_KEY`.
- Provider fallback details appear as an alert, not a success notice. Missing keys, rejected keys, permission/billing problems, exhausted quota, and temporary provider outages have distinct messages where the provider supplies an HTTP status.

`GET /api/health` reports whether provider credentials are configured and whether storage uses Redis or memory. A provider marked `true` means its key is present; it does **not** prove the provider API is reachable or that a request will succeed. If the UI says `Groq → Demo Adaptation` and mentions a timeout, Groq succeeded but translation fell back.

For serverless deployment, configure **both** Upstash Redis variables. Without Redis, state is held in process memory and is not reliable across serverless instances. A partially configured Redis connection fails explicitly.

## Browser media engine

The Studio starts with `public/samples/video-project.mp4` and a sample dub track from `public/samples/`; you can also load local video and audio files. Playback routes both tracks through the Web Audio API, keeps the dub aligned to video seeking, and automatically lowers the original track while the dub is playing.

- **Extract 16 kHz WAV** decodes the selected video's audio in the browser, converts it to mono at 16 kHz, and downloads a PCM WAV.
- **Export mix WAV** renders the original and dubbed tracks with their current levels and ducking in an `OfflineAudioContext`.
- **Export video WebM** records the video canvas and processed mixer output using `MediaRecorder`.

Playback, audio extraction, local alignment, mixing, and exports run in the browser. Transcription, translation, and speech synthesis use the configured providers. WebM export requires a browser with `MediaRecorder`, canvas capture, and Web Audio support.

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

MCP clients must send POST requests to `/api/mcp`; opening the endpoint in a browser sends GET and returns the expected “Use POST” response.

The creative agent is limited to 20 requests per IP per hour and MCP to 120 requests per IP per hour. Timeline/history state is passed by the caller, so undo/redo does not depend on server memory. The optional `DUB_UNLOCK_CODE` applies to agent requests and MCP requests.

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- Zod, Lucide React, and the Model Context Protocol SDK
- Vitest and the Vite React plugin for unit and evaluation tests (`npm test`, `npm run eval`)

## Tests, evaluations, and production build

Run the same checks as CI from the project root:

```powershell
npm ci
npm run lint
npx next typegen
npx tsc --noEmit
npm test
npm run eval
npm run build
```

- `npm test` runs the unit and API-route tests.
- `npm run eval` runs the focused creative-agent and dubbing evaluation suite. It checks timing-drift thresholds, overlap prevention, natural-language tool routing, translation validation, Gemini model/timeout fallback, audio playback-rate bounds, and telemetry/readiness behavior.
- Provider calls in automated tests are mocked. Passing tests does not verify live provider credentials, quotas, or network availability; test those with a short real clip after deployment.
- GitHub Actions runs lint, Next.js type generation, TypeScript, tests, evaluations, and a production build on pull requests to `main` and pushes to `main`.

## Deploying on Vercel

1. Import the GitHub repository on Vercel and set the root directory to the folder containing `package.json`.
2. In **Project Settings → Git**, confirm the **Production Branch**. This repository’s feature branch (`feat/ci`) is not production by itself; a push there may create only a preview deployment. Merge the reviewed feature pull request into the configured production branch (commonly `main`) after CI passes.
3. Add the provider variables listed above in **Project Settings → Environment Variables**, selecting the **Production** environment:
   - `GROQ_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`
   - Both Upstash Redis variables for reliable serverless job state and per-IP rate limits
   - Optional `DUB_UNLOCK_CODE` to require a passcode (`x-dub-unlock-code`)
4. If you add or change environment variables, redeploy so the production deployment receives them. If `DUB_UNLOCK_CODE` is set, enter the same code in the Studio’s **Access** control before running the provider pipeline.
5. After merging, open Vercel **Deployments** and wait for the deployment for the production branch/commit to show **Ready**.
6. Open `https://<your-domain>/api/health`. Confirm `status` is `ok`, expected providers are configured, and storage is `redis`.
7. Run **Transcribe & Dub** on a short clip. Confirm the result is provider-backed and includes generated audio. A notice such as `Groq → Demo Adaptation` means translation fell back; the health endpoint checks key presence, not successful API access.

Browser-side WAV extraction sends no more than 1.5 MB of audio to the transcription API. Job execution is split into steps to reduce serverless timeout risk. Mixing and `.wav` / `.webm` exports use browser Web Audio and Canvas `MediaRecorder`; no server-side `ffmpeg` is required.
