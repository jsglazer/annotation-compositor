/**
 * A small in-memory stand-in for the Zotero globals the Zotero-facing modules
 * touch, so they can be exercised headless in Node. Install with
 * `installZotero()` in `beforeEach`; it returns handles for assertions.
 */
import { vi } from "vitest";

export interface FakeTag {
  tag: string;
  type: number;
}

export interface FakeAnnotation {
  id: number;
  key: string;
  libraryID: number;
  parentID: number;
  parentItem: FakeAttachment;
  annotationType: string;
  annotationColor: string;
  annotationText: string;
  annotationComment: string;
  annotationPageLabel: string;
  annotationSortIndex: string;
  annotationAuthorName: string;
  annotationIsExternal: boolean;
  dateModified: string;
  tags: FakeTag[];
  editable: boolean;
  isAnnotation(): boolean;
  isEditable(op?: string): boolean;
  getTags(): FakeTag[];
  addTag(tag: string, type?: number): boolean;
  removeTag(tag: string): boolean;
  save(options?: unknown): Promise<boolean>;
}

export interface FakeAttachment {
  id: number;
  key: string;
  libraryID: number;
  parentItem: undefined;
  attachmentContentType: string;
  annotations: FakeAnnotation[];
  isAttachment(): boolean;
  isRegularItem(): boolean;
  isAnnotation(): boolean;
  getAnnotations(): FakeAnnotation[];
}

export interface ZoteroHandles {
  prefs: Map<string, unknown>;
  items: Map<number, FakeAnnotation | FakeAttachment>;
  logError: ReturnType<typeof vi.fn>;
  notify: ReturnType<typeof vi.fn>;
  copyText: ReturnType<typeof vi.fn>;
  erase: ReturnType<typeof vi.fn>;
  /** Replace to make the next transaction fail. */
  transaction: { fail: Error | null };
  observers: Map<string, { notify: (...args: unknown[]) => unknown }>;
  readerListeners: Map<string, (event: unknown) => void>;
}

let nextId = 100;

export function makeAttachment(libraryID = 1, key = `ATT${nextId}`): FakeAttachment {
  const attachment: FakeAttachment = {
    id: nextId++,
    key,
    libraryID,
    parentItem: undefined,
    attachmentContentType: "application/pdf",
    annotations: [],
    isAttachment: () => true,
    isRegularItem: () => false,
    isAnnotation: () => false,
    getAnnotations() {
      return this.annotations;
    },
  };
  return attachment;
}

export function makeAnnotation(
  attachment: FakeAttachment,
  key: string,
  tags: string[] = [],
  overrides: Partial<FakeAnnotation> = {},
): FakeAnnotation {
  const annotation: FakeAnnotation = {
    id: nextId++,
    key,
    libraryID: attachment.libraryID,
    parentID: attachment.id,
    parentItem: attachment,
    annotationType: "highlight",
    annotationColor: "#ffd400",
    annotationText: `text-${key}`,
    annotationComment: "",
    annotationPageLabel: "1",
    annotationSortIndex: "00001|000000|00000",
    annotationAuthorName: "",
    annotationIsExternal: false,
    dateModified: "2026-01-01",
    tags: tags.map((tag) => ({ tag, type: 0 })),
    editable: true,
    isAnnotation: () => true,
    isEditable() {
      return this.editable;
    },
    getTags() {
      return this.tags.map((tag) => ({ ...tag }));
    },
    addTag(tag: string, type = 0) {
      if (this.tags.some((existing) => existing.tag === tag)) {
        return false;
      }
      this.tags.push({ tag, type });
      return true;
    },
    removeTag(tag: string) {
      const before = this.tags.length;
      this.tags = this.tags.filter((existing) => existing.tag !== tag);
      return this.tags.length !== before;
    },
    save: async () => true,
    ...overrides,
  };
  attachment.annotations.push(annotation);
  return annotation;
}

export function installZotero(): ZoteroHandles {
  const prefs = new Map<string, unknown>();
  const items = new Map<number, FakeAnnotation | FakeAttachment>();
  const logError = vi.fn();
  const notify = vi.fn();
  const copyText = vi.fn();
  const transaction = { fail: null as Error | null };
  const observers = new Map<string, { notify: (...args: unknown[]) => unknown }>();
  const readerListeners = new Map<string, (event: unknown) => void>();
  const erase = vi.fn(async (ids: number[]) => {
    for (const id of ids) {
      const item = items.get(id) as FakeAnnotation | undefined;
      if (item !== undefined && item.isAnnotation()) {
        item.parentItem.annotations = item.parentItem.annotations.filter(
          (annotation) => annotation.id !== id,
        );
      }
      items.delete(id);
    }
  });
  let observerCount = 0;

  const zotero = {
    isMac: true,
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, value: unknown) => {
        prefs.set(key, value);
        return true;
      },
    },
    DB: {
      executeTransaction: async (fn: () => Promise<unknown>) => {
        if (transaction.fail !== null) {
          const error = transaction.fail;
          transaction.fail = null;
          throw error;
        }
        return fn();
      },
    },
    Items: {
      get: (ids: number | number[]) =>
        Array.isArray(ids)
          ? ids.map((id) => items.get(id)).filter((item) => item !== undefined)
          : (items.get(ids) ?? false),
      getByLibraryAndKey: (libraryID: number, key: string) =>
        [...items.values()].find(
          (item) => item.libraryID === libraryID && item.key === key,
        ) ?? false,
      erase,
    },
    Libraries: {
      userLibraryID: 1,
      getAll: () => [{ libraryID: 1 }, { libraryID: 2 }],
    },
    Notifier: {
      registerObserver: (observer: { notify: (...args: unknown[]) => unknown }) => {
        const id = `obs${observerCount++}`;
        observers.set(id, observer);
        return id;
      },
      unregisterObserver: (id: string) => observers.delete(id),
    },
    Reader: {
      registerEventListener: (type: string, handler: (event: unknown) => void) => {
        readerListeners.set(type, handler);
      },
      unregisterEventListener: (type: string) => readerListeners.delete(type),
    },
    DataDirectory: { dir: "/data" },
    logError,
    debug: vi.fn(),
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.Zotero = zotero;
  globals.ztoolkit = { notify, copyText, log: vi.fn() };
  return {
    prefs,
    items,
    logError,
    notify,
    copyText,
    erase,
    transaction,
    observers,
    readerListeners,
  };
}

/** Register fake items so `Zotero.Items.get` can find them. */
export function register(
  handles: ZoteroHandles,
  ...entries: (FakeAnnotation | FakeAttachment)[]
): void {
  for (const entry of entries) {
    handles.items.set(entry.id, entry);
  }
}

/** A promise plus its resolver, for holding an async step open. */
export function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * In-memory IOUtils / PathUtils, enough for the snapshot store: a flat map of
 * absolute path → file contents, "/"-separated.
 */
export function installFileSystem(): Map<string, string> {
  const files = new Map<string, string>();
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.PathUtils = {
    join: (...parts: string[]) => parts.join("/").replace(/\/+/g, "/"),
    filename: (path: string) => path.slice(path.lastIndexOf("/") + 1),
    parent: (path: string) => path.slice(0, path.lastIndexOf("/")) || null,
  };
  globals.IOUtils = {
    makeDirectory: async () => undefined,
    writeUTF8: async (path: string, data: string) => {
      files.set(path, data);
      return data.length;
    },
    readUTF8: async (path: string) => {
      const data = files.get(path);
      if (data === undefined) {
        throw new Error(`ENOENT ${path}`);
      }
      return data;
    },
    remove: async (path: string) => {
      files.delete(path);
    },
    getChildren: async (dir: string) =>
      [...files.keys()].filter(
        (path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes("/"),
      ),
    exists: async (path: string) => files.has(path),
  };
  return files;
}
