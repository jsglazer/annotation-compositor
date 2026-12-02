/**
 * Drag-and-drop payloads for the Groups panel: what a dragged row carries, and
 * reading it back on drop.
 */

export const DRAG_MIME = "application/x-annotation-compositor";

export interface DragPayload {
  readonly ids: string[];
  readonly sourceKey: string | null;
  readonly folderKey: string | null;
}

/** Minimal DataTransfer surface, so the codec is testable without a DOM. */
interface TransferLike {
  setData(type: string, data: string): void;
  getData(type: string): string;
  effectAllowed?: string;
}

export function writeDrag(transfer: TransferLike | null, payload: DragPayload): void {
  if (transfer === null) {
    return;
  }
  const raw = JSON.stringify(payload);
  transfer.setData(DRAG_MIME, raw);
  // Gecko will not start a drag whose DataTransfer carries only an unknown
  // custom type; the plain-text copy makes the drag valid and doubles as the
  // read-back path when the custom type does not survive the drop.
  transfer.setData("text/plain", raw);
  transfer.effectAllowed = "copyMove";
}

/** Parse a drag payload, tolerating the loss of the custom MIME type. */
export function parseDragPayload(raw: string): DragPayload | null {
  if (raw.length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DragPayload>;
    return Array.isArray(parsed.ids) &&
      parsed.ids.every((id) => typeof id === "string") &&
      (parsed.folderKey === null || typeof parsed.folderKey === "string")
      ? {
          ids: parsed.ids,
          sourceKey: typeof parsed.sourceKey === "string" ? parsed.sourceKey : null,
          folderKey: parsed.folderKey ?? null,
        }
      : null;
  } catch {
    // Something else was dropped on the panel (a file, a Zotero item, text).
    return null;
  }
}

export function readDrag(transfer: TransferLike | null): DragPayload | null {
  if (transfer === null) {
    return null;
  }
  return parseDragPayload(transfer.getData(DRAG_MIME) || transfer.getData("text/plain"));
}
