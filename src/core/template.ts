/**
 * Liquid rendering for export templates, on top of liquidjs.
 * Pure: no globals, no I/O, no DOM. Partials come from an in-memory map, so the
 * engine never reads a file or a URL itself.
 *
 * Nothing is escaped automatically. A template escapes with a filter:
 *
 * - `tex` — escape a value for LaTeX body text.
 * - `html` — escape a value for HTML.
 * - `entry` — an annotation written through the user's entry format, its values
 *   escaped for the template's output type.
 *
 * Everything standard Liquid offers (`if`, `unless`, `forloop.first`, `where`,
 * `group_by`, `render`, …) is available as liquidjs ships it.
 */
import { Liquid } from "liquidjs";
import { escaperFor, formatEntry } from "./entryFormat.js";
import type { EscapeKind } from "./entryFormat.js";
import { entryValues, isExportAnnotation } from "./exportModel.js";

export type TemplateContext = Record<string, unknown>;

export interface RenderOptions {
  /** Templates that `{% render 'name' %}` and `{% include 'name' %}` can use. */
  readonly partials?: Readonly<Record<string, string>>;
  /** The user's one-line entry format; blank means the default. */
  readonly entryFormat?: string;
  /** How the `entry` filter escapes values; `none` by default. */
  readonly escape?: EscapeKind;
}

/** A mistake in a template, as opposed to a bug in the plugin. */
export class TemplateError extends Error {}

/** Longest a single render may take, so a runaway loop cannot freeze Zotero. */
const RENDER_LIMIT_MS = 10_000;
/** liquidjs's allocation budget; stops ranges such as `(1..999999999)`. */
const MEMORY_LIMIT = 100_000_000;

/** A filter's input as text: nil is empty, and a list is joined like Liquid prints it. */
function toText(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  return Array.isArray(value) ? value.map(toText).join("") : String(value);
}

function createEngine(options: RenderOptions): Liquid {
  const engine = new Liquid({
    templates: { ...options.partials },
    // A misspelt filter is reported rather than silently ignored.
    strictFilters: true,
    renderLimit: RENDER_LIMIT_MS,
    memoryLimit: MEMORY_LIMIT,
  });
  const tex = escaperFor("tex");
  const html = escaperFor("html");
  engine.registerFilter("tex", (value: unknown) => tex(toText(value)));
  engine.registerFilter("html", (value: unknown) => html(toText(value)));
  engine.registerFilter("entry", (value: unknown) => {
    if (!isExportAnnotation(value)) {
      throw new Error("the entry filter needs an annotation: {{ annotation | entry }}");
    }
    return formatEntry(
      options.entryFormat ?? "",
      entryValues(value),
      options.escape ?? "none",
    );
  });
  return engine;
}

/** Render a template against a context. Throws {@link TemplateError} when it is faulty. */
export function renderTemplate(
  template: string,
  context: TemplateContext,
  options: RenderOptions = {},
): string {
  try {
    return String(createEngine(options).parseAndRenderSync(template, context));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // The stack-overflow wordings of Zotero (Firefox) and Node.
    throw new TemplateError(
      /too much recursion|call stack size|stack overflow/i.test(message)
        ? "a partial keeps rendering itself without an end."
        : message,
    );
  }
}
