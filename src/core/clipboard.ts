/**
 * Plain-text clipboard payloads for panel annotation rows. Pure: the custom
 * colour labels are fetched by the caller and passed in.
 */
import { resolveColorLabel } from "./colorNames.js";
import type { AnnotationRecord } from "./types.js";

/** Blank line between annotations when several are copied at once. */
export const CLIPBOARD_SEPARATOR = "\n\n";

/**
 * One annotation: `{annotated text} ({Color}: {page})`, followed by the comment
 * (if any) on its own paragraph. `{Color}` is the Enhanced Notes custom label
 * for the annotation's colour when one is set, else Zotero's built-in name.
 */
export function formatClipboardEntry(
  annotation: AnnotationRecord,
  colorLabels: Readonly<Record<string, string>>,
): string {
  const primary =
    annotation.text.length > 0
      ? annotation.text
      : annotation.comment.length > 0
        ? annotation.comment
        : `(${annotation.type})`;
  const colorLabel = resolveColorLabel(annotation.color, colorLabels);
  const suffix =
    annotation.pageLabel.length > 0
      ? `${colorLabel}: ${annotation.pageLabel}`
      : colorLabel;
  const line = `${primary} (${suffix})`;
  return annotation.text.length > 0 && annotation.comment.length > 0
    ? `${line}\n\n${annotation.comment}`
    : line;
}

/** Several annotations, in the order given, separated by a blank line. */
export function formatClipboardEntries(
  annotations: readonly AnnotationRecord[],
  colorLabels: Readonly<Record<string, string>>,
): string {
  return annotations
    .map((annotation) => formatClipboardEntry(annotation, colorLabels))
    .join(CLIPBOARD_SEPARATOR);
}
