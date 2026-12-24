/**
 * How files in the user's templates folder become export templates.
 * Pure: no globals, no I/O.
 *
 * The file name says what a template produces: `Handout.tex.liquid` is TeX,
 * `Page.html.liquid` HTML, `Notes.md.liquid` Markdown. Without a known inner
 * extension (`Notes.liquid`) it is Markdown. A name starting with `_` is a
 * partial: usable from other templates, but not offered for export.
 */
import { HTML_OUTPUT, MARKDOWN_OUTPUT, TEX_OUTPUT } from "./defaultTemplates.js";
import type { ExportTemplate, OutputType, TemplatePreset } from "./defaultTemplates.js";

export const TEMPLATE_SUFFIX = ".liquid";
const USER_ID_PREFIX = "user:";

/** One `.liquid` file as read from disk. */
export interface TemplateFile {
  readonly name: string;
  readonly source: string;
}

export interface UserTemplates {
  readonly templates: readonly ExportTemplate[];
  /** Every file by name, with and without `.liquid`, for `{% render %}`. */
  readonly partials: Readonly<Record<string, string>>;
}

export const NO_USER_TEMPLATES: UserTemplates = { templates: [], partials: {} };

const OUTPUT_TYPES: Readonly<Record<string, OutputType>> = {
  md: MARKDOWN_OUTPUT,
  markdown: MARKDOWN_OUTPUT,
  html: HTML_OUTPUT,
  htm: HTML_OUTPUT,
  tex: TEX_OUTPUT,
};

const TYPE_NAMES: Readonly<Record<string, string>> = {
  md: "Markdown",
  html: "HTML",
  tex: "TeX",
};

/** Whether a file in the folder is a template at all (hidden files are not). */
export function isTemplateFile(name: string): boolean {
  return (
    !name.startsWith(".") &&
    name.length > TEMPLATE_SUFFIX.length &&
    name.toLowerCase().endsWith(TEMPLATE_SUFFIX)
  );
}

function toTemplate(file: TemplateFile): ExportTemplate {
  const base = file.name.slice(0, -TEMPLATE_SUFFIX.length);
  const dot = base.lastIndexOf(".");
  const inner = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  const known = Object.hasOwn(OUTPUT_TYPES, inner);
  return {
    ...(known ? OUTPUT_TYPES[inner] : MARKDOWN_OUTPUT),
    id: USER_ID_PREFIX + file.name,
    label: known ? base.slice(0, dot) : base,
    source: "user",
    template: file.source,
  };
}

export function buildUserTemplates(files: readonly TemplateFile[]): UserTemplates {
  const partials: Record<string, string> = {};
  for (const file of files) {
    partials[file.name] = file.source;
    partials[file.name.slice(0, -TEMPLATE_SUFFIX.length)] = file.source;
  }
  return {
    templates: files
      .filter((file) => !file.name.startsWith("_"))
      .map(toTemplate)
      .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)),
    partials,
  };
}

/** A template as listed in the export dialog and in Settings, with its source. */
export function describeTemplate(template: ExportTemplate): string {
  return template.source === "built-in"
    ? `${template.label}  (built-in)`
    : `${template.label} [${TYPE_NAMES[template.extension]}]  (my folder)`;
}

/** File name for a copy of a preset that does not collide with `existing` names. */
export function copyFileName(
  preset: TemplatePreset,
  existing: readonly string[],
): string {
  // macOS and Windows file names are case-insensitive.
  const taken = new Set(existing.map((name) => name.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? "" : ` ${n}`;
    const name = `${preset.copyName}${suffix}.${preset.extension}${TEMPLATE_SUFFIX}`;
    if (!taken.has(name.toLowerCase())) {
      return name;
    }
  }
}
