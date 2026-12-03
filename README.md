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

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- Zod, Lucide React, and the Model Context Protocol SDK
- Vitest and the Vite React plugin for unit and evaluation tests (`npm test`)
