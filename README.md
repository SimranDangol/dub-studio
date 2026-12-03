# Dub Studio

A browser-first workspace for translating and dubbing video. Built with Next.js App Router, TypeScript, and Tailwind CSS.

## Getting started

```bash
npm install
Copy-Item .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Provider credentials are optional for the initial Studio shell; configure them in `.env.local` as later pipeline features are added.

## Health check

`GET /api/health` returns `{ "status": "ok" }`.

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- Zod, Lucide React, and the Model Context Protocol SDK
- Vitest and the Vite React plugin for future unit and evaluation tests
