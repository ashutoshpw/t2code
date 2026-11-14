import { FanoutRecovery, type FanoutOutcome } from "./lib/composerFanout";
import {
  ComposerContextRecord,
  ChatAttachment,
  RunId,
  MessageId,
  EnvironmentId,
  ThreadId,
  ForwardCompatibleArray,
  SpaceContextSelector,
} from "@t2code/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  PersistedComposerContext,
  PersistedComposerFileAttachment,
  PersistedComposerImageAttachment,
} from "./composerDraftStore";
import { createMemoryStorage, type StateStorage } from "./lib/storage";

export const PROMPT_STASH_STORAGE_KEY = "t2code:prompt-stash:v2";
const LEGACY_PROMPT_STASH_STORAGE_KEY = "t2code:prompt-stash:v1";
const PROMPT_STASH_STORAGE_VERSION = 2;

// A sanity bound; storage quota is the real limit and reports its own failure.
export const MAX_STASH_ENTRIES = 100;
// Share localStorage's ~5MB quota with drafts; record oversized attachments in droppedImageNames.
export const MAX_STASH_ENTRY_ATTACHMENT_CHARS = 2_700_000;

const StashEntrySchema = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  prompt: Schema.String,
  attachments: Schema.Array(PersistedComposerImageAttachment),
  files: Schema.optionalKey(Schema.Array(PersistedComposerFileAttachment)),
  droppedImageNames: Schema.Array(Schema.String),
  unreadableImageNames: Schema.optionalKey(Schema.Array(Schema.String)),
  pendingImageCount: Schema.optionalKey(Schema.Number),
  selectors: Schema.optionalKey(Schema.Array(SpaceContextSelector).check(Schema.isMaxLength(200))),
  records: Schema.optionalKey(ForwardCompatibleArray(ComposerContextRecord)),
  recovery: Schema.optionalKey(
    Schema.Struct({
      environmentId: EnvironmentId,
      threadId: ThreadId,
      draftId: Schema.optionalKey(Schema.String),
      targetKey: Schema.String,
      context: PersistedComposerContext,
      fanout: Schema.optionalKey(FanoutRecovery),
      queuedEdit: Schema.optionalKey(
        Schema.Struct({
          runId: RunId,
          messageId: MessageId,
          attachments: Schema.Array(ChatAttachment).check(Schema.isMaxLength(100)),
          saveOutcome: Schema.Literals(["not-sent", "uncertain", "accepted"]),
        }),
      ),
    }),
  ),
});
export type PromptStashEntry = typeof StashEntrySchema.Type;

const PersistedPromptStashState = Schema.Struct({
  entries: Schema.Array(StashEntrySchema),
});
type PersistedPromptStashState = typeof PersistedPromptStashState.Type;

const decodePersistedPromptStashState = Schema.decodeUnknownSync(PersistedPromptStashState);

// Encoders cannot survive reload; clear orphaned counts so entries remain restorable.
function clearOrphanedPendingImages(entry: PromptStashEntry): PromptStashEntry {
  if (!entry.pendingImageCount) return entry;
  return {
    ...entry,
    pendingImageCount: 0,
    unreadableImageNames: [
      ...(entry.unreadableImageNames ?? []),
      ...Array.from(
        { length: entry.pendingImageCount },
        (_, index) => `image ${index + 1} (not saved before reload)`,
      ),
    ],
  };
}

export function partitionStashAttachments(
  attachments: ReadonlyArray<PersistedComposerImageAttachment>,
): {
  kept: PersistedComposerImageAttachment[];
  droppedNames: string[];
} {
  const kept: PersistedComposerImageAttachment[] = [];
  const droppedNames: string[] = [];
  let usedChars = 0;
  for (const attachment of attachments) {
    if (usedChars + attachment.dataUrl.length > MAX_STASH_ENTRY_ATTACHMENT_CHARS) {
      droppedNames.push(attachment.name);
      continue;
    }
    usedChars += attachment.dataUrl.length;
    kept.push(attachment);
  }
  return { kept, droppedNames };
}

// Accessing localStorage itself can throw SecurityError before get/set.
function resolveBaseStorage(): { storage: StateStorage; durable: boolean } {
  try {
    if (typeof localStorage !== "undefined") {
      return { storage: localStorage, durable: true };
    }
  } catch {}
  return { storage: createMemoryStorage(), durable: false };
}

const { storage: baseStashStorage, durable: storageIsDurable } = resolveBaseStorage();

const unpersistedFinalizedEntryIds = new Set<string>();

// Clear the composer only after a durable write; debounce cannot confirm durability.
function persistEntries(entries: ReadonlyArray<PromptStashEntry>): {
  written: boolean;
  durable: boolean;
} {
  try {
    baseStashStorage.setItem(
      PROMPT_STASH_STORAGE_KEY,
      JSON.stringify({
        version: PROMPT_STASH_STORAGE_VERSION,
        state: { entries },
      }),
    );
    unpersistedFinalizedEntryIds.clear();
    return { written: true, durable: storageIsDurable };
  } catch (error) {
    console.error("[PROMPT-STASH] Could not persist stash (storage quota?).", error);
    return { written: false, durable: false };
  }
}

function readStoredEntries(): ReadonlyArray<PromptStashEntry> | null {
  try {
    const raw = baseStashStorage.getItem(PROMPT_STASH_STORAGE_KEY);
    if (raw === null) return [];
    if (typeof raw !== "string" || raw.length === 0) return null;
    const parsed: unknown = JSON.parse(raw);
    const state = (parsed as { state?: unknown } | null)?.state;
    if (!state) return null;
    return decodePersistedPromptStashState(state).entries;
  } catch {
    return null;
  }
}

function readPersistedEntries(): ReadonlyArray<PromptStashEntry> | null {
  return readStoredEntries()?.map(clearOrphanedPendingImages) ?? null;
}

/**
 * Starts each write from storage so other tabs' stashes, takes and finalized images survive.
 * Local encoding and failed finalize writes retain ownership while the stored entry exists.
 */
function latestEntries(memory: ReadonlyArray<PromptStashEntry>): ReadonlyArray<PromptStashEntry> {
  const stored = readStoredEntries();
  if (!stored) return memory;
  const storedIds = new Set(stored.map((entry) => entry.id));
  for (const id of unpersistedFinalizedEntryIds) {
    if (!storedIds.has(id)) unpersistedFinalizedEntryIds.delete(id);
  }
  const memoryById = new Map(memory.map((entry) => [entry.id, entry]));
  return stored.map((entry) => {
    const local = memoryById.get(entry.id);
    if (
      local &&
      (local.pendingImageCount ||
        entry.pendingImageCount ||
        unpersistedFinalizedEntryIds.has(entry.id))
    ) {
      return local;
    }
    return clearOrphanedPendingImages(entry);
  });
}

interface PromptStashStoreState {
  entries: ReadonlyArray<PromptStashEntry>;
  activeRecoveryIds: ReadonlyArray<string>;
  reserveSendRecovery: (entry: PromptStashEntry) => { written: boolean; durable: boolean };
  settleSendRecovery: (entryId: string, sent: boolean) => { durable: boolean };
  recordFanoutOutcome: (
    entryId: string,
    attemptId: string,
    outcome: FanoutOutcome,
  ) => { durable: boolean; updated: boolean };
  stashEntry: (entry: PromptStashEntry) => {
    /** True when the stash already holds MAX_STASH_ENTRIES; nothing was written. */
    full: boolean;
    /** False when the write failed outright (e.g. quota or a full stash); nothing was kept. */
    written: boolean;
    /** False for failed writes or in-memory fallback; the entry will not survive reload. */
    durable: boolean;
  };
  /** durable=false means removal was not persisted and reload would restore the entry. */
  takeEntry: (entryId: string) => { entry: PromptStashEntry | null; durable: boolean };
  /** attached=false means the entry disappeared while encoding, so images could not be saved. */
  finalizeEntryImages: (
    entryId: string,
    images: {
      attachments: ReadonlyArray<PersistedComposerImageAttachment>;
      droppedImageNames: ReadonlyArray<string>;
      unreadableImageNames: ReadonlyArray<string>;
    },
  ) => { attached: boolean; durable: boolean };
}

export const usePromptStashStore = create<PromptStashStoreState>()((set, get) => ({
  entries: [],
  activeRecoveryIds: [],
  reserveSendRecovery: (entry) => {
    const entries = get().entries;
    if (
      !storageIsDurable ||
      !entry.recovery ||
      entries.length >= MAX_STASH_ENTRIES ||
      entries.some((candidate) => candidate.id === entry.id)
    ) {
      return { written: false, durable: false };
    }
    const nextEntries = [entry, ...entries];
    const result = persistEntries(nextEntries);
    if (result.durable)
      set({ entries: nextEntries, activeRecoveryIds: [...get().activeRecoveryIds, entry.id] });
    return result;
  },
  recordFanoutOutcome: (entryId, attemptId, outcome) => {
    const entries = get().entries;
    const index = entries.findIndex((entry) => entry.id === entryId);
    const entry = entries[index];
    const recovery = entry?.recovery;
    const fanout = recovery?.fanout;
    const attempt = fanout?.attempts.find((value) => value.id === attemptId);
    if (
      !entry ||
      !recovery ||
      !fanout ||
      !attempt ||
      !get().activeRecoveryIds.includes(entryId) ||
      !(
        (attempt.outcome === "not-sent" && outcome === "uncertain") ||
        (attempt.outcome === "uncertain" && outcome !== "uncertain")
      )
    )
      return { updated: false, durable: false };
    const nextEntries = [...entries];
    nextEntries[index] = {
      ...entry,
      recovery: {
        ...recovery,
        fanout: {
          ...fanout,
          attempts: fanout.attempts.map((value) =>
            value.id === attemptId ? { ...value, outcome } : value,
          ),
        },
      },
    };
    const result = persistEntries(nextEntries);
    // Dispatch requires the durable uncertainty marker; acknowledgements can still be shown live.
    if (result.durable || outcome !== "uncertain") set({ entries: nextEntries });
    return { updated: true, durable: result.durable };
  },
  settleSendRecovery: (entryId, sent) => {
    set({ activeRecoveryIds: get().activeRecoveryIds.filter((id) => id !== entryId) });
    if (!sent) return { durable: true };
    const entries = get().entries;
    if (!entries.some((entry) => entry.id === entryId && entry.recovery)) return { durable: true };
    const nextEntries = entries.filter((entry) => entry.id !== entryId);
    const result = persistEntries(nextEntries);
    if (result.durable) set({ entries: nextEntries });
    return { durable: result.durable };
  },
  stashEntry: (entry) => {
    if (get().entries.some((candidate) => candidate.id === entry.id))
      return { full: false, written: false, durable: false };
    const currentEntries = latestEntries(get().entries);
    // Never discard a stashed prompt to make room; the user decides what to remove.
    if (currentEntries.length >= MAX_STASH_ENTRIES) {
      return { full: true, written: false, durable: false };
    }
    const nextEntries = [entry, ...currentEntries];
    const { written, durable } = persistEntries(nextEntries);
    // Failed writes must not duplicate the intact composer.
    if (!written) {
      return { full: false, written: false, durable: false };
    }
    set(() => ({ entries: nextEntries }));
    return { full: false, written: true, durable };
  },
  takeEntry: (entryId) => {
    if (get().activeRecoveryIds.includes(entryId)) return { entry: null, durable: false };
    const entries = latestEntries(get().entries);
    const entry = entries.find((candidate) => candidate.id === entryId) ?? null;
    if (!entry) return { entry: null, durable: true };
    const nextEntries = entries.filter((candidate) => candidate.id !== entryId);
    const { durable } = persistEntries(nextEntries);
    unpersistedFinalizedEntryIds.delete(entryId);
    set(() => ({ entries: nextEntries }));
    return { entry, durable };
  },
  finalizeEntryImages: (entryId, images) => {
    const entries = latestEntries(get().entries);
    const index = entries.findIndex((candidate) => candidate.id === entryId);
    const existing = index === -1 ? undefined : entries[index];
    if (!existing) return { attached: false, durable: true };
    const nextEntries = [...entries];
    nextEntries[index] = {
      ...existing,
      attachments: images.attachments,
      droppedImageNames: images.droppedImageNames,
      unreadableImageNames: images.unreadableImageNames,
      pendingImageCount: 0,
    };
    const { written, durable } = persistEntries(nextEntries);
    if (!written) unpersistedFinalizedEntryIds.add(entryId);
    set(() => ({ entries: nextEntries }));
    return { attached: true, durable };
  },
}));

{
  try {
    baseStashStorage.removeItem(LEGACY_PROMPT_STASH_STORAGE_KEY);
  } catch {}
  const persisted = readPersistedEntries();
  if (persisted) {
    usePromptStashStore.setState({ entries: persisted });
  }
  // Storage events fire only for other tabs' writes; a null key means storage was cleared.
  if (storageIsDurable && typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key !== PROMPT_STASH_STORAGE_KEY && event.key !== null) return;
      usePromptStashStore.setState((state) => ({ entries: latestEntries(state.entries) }));
    });
  }
}

export function writePromptStashStorageForTest(raw: string): void {
  baseStashStorage.setItem(PROMPT_STASH_STORAGE_KEY, raw);
  usePromptStashStore.setState({ entries: readPersistedEntries() ?? [] });
}
