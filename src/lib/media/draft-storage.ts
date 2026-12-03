import type { TimelineHistory } from "@/lib/agent/tools";
import type { StudioSegment } from "@/components/segment-timeline";

export interface StoredMediaBlob {
  name: string;
  blob: Blob;
}

export interface StudioDraft {
  video: StoredMediaBlob | null;
  dub: StoredMediaBlob | null;
  targetLanguage: string;
  originalVolume: number;
  dubVolume: number;
  autoDuck: boolean;
  showSubtitles: boolean;
  segments: StudioSegment[];
  selectedSegmentId: string | null;
  history: TimelineHistory;
  pipelineMode: string | null;
  updatedAt: number;
}

const DB_NAME = "dub-studio-db";
const DB_VERSION = 1;
const STORE_NAME = "drafts";
const DRAFT_KEY = "current";

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed."));
  });
}

export async function loadStudioDraft(): Promise<StudioDraft | null> {
  const db = await openDraftDb();
  if (!db) {
    return null;
  }

  try {
    return await new Promise<StudioDraft | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(DRAFT_KEY);
      request.onsuccess = () => resolve((request.result as StudioDraft | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error("Could not read draft."));
    });
  } finally {
    db.close();
  }
}

export async function saveStudioDraft(draft: StudioDraft): Promise<void> {
  const db = await openDraftDb();
  if (!db) {
    return;
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(draft, DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not save draft."));
    });
  } finally {
    db.close();
  }
}

export async function clearStudioDraft(): Promise<void> {
  const db = await openDraftDb();
  if (!db) {
    return;
  }

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Could not clear draft."));
    });
  } finally {
    db.close();
  }
}
