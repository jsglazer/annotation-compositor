/**
 * Settings sync against a mocked Zotero (audit Reliability #6): an edit made
 * inside the push debounce right before quitting must not be reverted by the
 * next startup's pull of the older note.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAYLOAD_VERSION, encodeSettingsNote } from "../src/core/settingsNote.js";
import { PREF_KEYS, getSyncPendingSince } from "../src/modules/prefs.js";
import {
  QUIT_TOPIC,
  SETTINGS_NOTE_TAG,
  SettingsSync,
} from "../src/modules/settingsSync.js";
import { installZotero } from "./zoteroMock.js";
import type { ZoteroHandles } from "./zoteroMock.js";

interface FakeNote {
  id: number;
  html: string;
  deleted: boolean;
  isNote(): boolean;
  getNote(): string;
  setNote(html: string): void;
  saveTx(): Promise<boolean>;
  hasTag(tag: string): boolean;
  addTag(): void;
}

let z: ZoteroHandles;
let notes: FakeNote[];
let quitObservers: { observe: () => void }[];

function note(html: string): FakeNote {
  return {
    id: 500 + notes.length,
    html,
    deleted: false,
    isNote: () => true,
    getNote() {
      return this.html;
    },
    setNote(value: string) {
      this.html = value;
    },
    saveTx: vi.fn(async () => true),
    hasTag: (tag: string) => tag === SETTINGS_NOTE_TAG,
    addTag: () => undefined,
  };
}

function payload(updated: number, prefix: string): string {
  return encodeSettingsNote({
    version: PAYLOAD_VERSION,
    updated,
    prefs: { [PREF_KEYS.tagPrefix]: prefix },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  z = installZotero();
  notes = [];
  quitObservers = [];
  const zotero = (globalThis as unknown as { Zotero: Record<string, unknown> }).Zotero;
  zotero.Tags = {
    getID: () => 1,
    getTagItems: async () => notes.map((entry) => entry.id),
  };
  (zotero.Items as Record<string, unknown>).getAsync = async (ids: number[]) =>
    notes.filter((entry) => ids.includes(entry.id));
  zotero.Item = function (this: FakeNote) {
    const created = note("");
    notes.push(created);
    return created;
  } as unknown;
  (globalThis as unknown as { Services: unknown }).Services = {
    obs: {
      addObserver: (observer: { observe: () => void }, topic: string) => {
        if (topic === QUIT_TOPIC) quitObservers.push(observer);
      },
      removeObserver: () => undefined,
    },
  };
  z.prefs.set(PREF_KEYS.tagPrefix, "grp");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SettingsSync pending-edit protection", () => {
  it("marks a local edit pending as soon as it is made", () => {
    const sync = new SettingsSync(2000);
    vi.setSystemTime(10_000);
    sync.schedulePush();
    expect(getSyncPendingSince()).toBe(10_000);
    sync.unregister();
  });

  it("does not adopt an OLDER note over an edit that never got pushed", async () => {
    notes.push(note(payload(5_000, "old")));
    z.prefs.set(PREF_KEYS.tagPrefix, "mine");
    // Last session: edited at t=9000, quit before the debounce fired.
    z.prefs.set(PREF_KEYS.syncPendingSince, "9000");

    const sync = new SettingsSync(2000);
    await sync.pull();
    await vi.runOnlyPendingTimersAsync();

    expect(z.prefs.get(PREF_KEYS.tagPrefix)).toBe("mine");
    // ...and the local edit is pushed up instead, clearing the marker.
    expect(notes[0].html).toContain("mine");
    expect(getSyncPendingSince()).toBe(0);
  });

  it("adopts a note that is NEWER than the pending edit", async () => {
    notes.push(note(payload(12_000, "remote")));
    z.prefs.set(PREF_KEYS.tagPrefix, "mine");
    z.prefs.set(PREF_KEYS.syncPendingSince, "9000");

    const sync = new SettingsSync(2000);
    expect(await sync.pull()).toBe(1);
    expect(z.prefs.get(PREF_KEYS.tagPrefix)).toBe("remote");
    expect(getSyncPendingSince()).toBe(0);
  });

  it("flushes a debounced push when the app is asked to quit", async () => {
    notes.push(note(payload(1_000, "grp")));
    const sync = new SettingsSync(60_000);
    await sync.start();
    z.prefs.set(PREF_KEYS.tagPrefix, "edited");
    sync.schedulePush();
    expect(quitObservers).toHaveLength(1);

    quitObservers[0].observe();
    await vi.advanceTimersByTimeAsync(0);
    expect(notes[0].html).toContain("edited");
    expect(getSyncPendingSince()).toBe(0);
    sync.unregister();
  });
});
