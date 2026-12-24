/**
 * Shipped export templates, in Liquid. Pure data — no globals, no I/O.
 *
 * Each preset is one self-contained template, because the user can copy it into
 * their templates folder and edit it there. Subfolders are therefore walked with
 * the flat `folder.descendants` list rather than a recursive partial.
 *
 * Every annotation is printed through the `entry` filter, so the entry-format
 * preference applies to every preset alike.
 *
 * TeX note: a Liquid tag may not touch a TeX brace (`\section{{{ x }}}` is
 * misread), so TeX templates pad tags with a space: `\section*{ {{ x }} }`.
 * LaTeX ignores that space.
 */
import type { EscapeKind } from "./entryFormat.js";

/** What a template produces: the file it is saved as and how values are escaped. */
export interface OutputType {
  readonly extension: string;
  /** How the `entry` filter escapes an annotation's values. */
  readonly escape: EscapeKind;
  /** TeX templates get the preamble preference as `{{ preamble }}`. */
  readonly standaloneTex?: boolean;
}

export interface ExportTemplate extends OutputType {
  readonly id: string;
  readonly label: string;
  readonly source: "built-in" | "user";
  readonly template: string;
}

export interface TemplatePreset extends ExportTemplate {
  readonly source: "built-in";
  /** File name (without extensions) of a copy in the user's templates folder. */
  readonly copyName: string;
}

export const MARKDOWN_OUTPUT: OutputType = { extension: "md", escape: "none" };
export const HTML_OUTPUT: OutputType = { extension: "html", escape: "html" };
export const TEX_OUTPUT: OutputType = {
  extension: "tex",
  escape: "tex",
  standaloneTex: true,
};

/** The loop that prints a list of annotations, one entry each. */
function entries(list: string, entry: string): string {
  return `{% for annotation in ${list} -%}
${entry}
{% endfor -%}`;
}

// ---------------------------------------------------------------- Markdown

const MARKDOWN_ENTRY = `- {{ annotation | entry }}
{% if annotation.showComment %}  - {{ annotation.comment }}
{% endif -%}`;

export const MARKDOWN_PRESET: TemplatePreset = {
  ...MARKDOWN_OUTPUT,
  id: "markdown",
  label: "Markdown",
  source: "built-in",
  copyName: "Markdown",
  template: `# {{ title }}

{% for folder in folders -%}
## {{ folder.path }}

{% if folder.hasAnnotations -%}
{% for annotation in folder.annotations -%}
${MARKDOWN_ENTRY}
{% endfor %}
{% endif -%}
{% for sub in folder.descendants -%}
### {{ sub.path }}
{% if sub.hasAnnotations -%}
{% for annotation in sub.annotations -%}
${MARKDOWN_ENTRY}
{% endfor %}
{% endif -%}
{% endfor %}
{% endfor -%}
{% if hasUngrouped -%}
## Ungrouped

${entries("ungrouped", MARKDOWN_ENTRY)}
{% endif -%}
`,
};

// Group > Label: top-level folders are ##, their labels ###; subfolders ###,
// their labels ####.
export const MARKDOWN_LABELS_PRESET: TemplatePreset = {
  ...MARKDOWN_OUTPUT,
  id: "markdown-labels",
  label: "Markdown — Group > Label",
  source: "built-in",
  copyName: "Markdown by label",
  template: `# {{ title }}

{% for folder in folders -%}
## {{ folder.path }}

{% for group in folder.labelGroups -%}
### {{ group.label }}

{% for annotation in group.annotations -%}
${MARKDOWN_ENTRY}
{% endfor %}
{% endfor -%}
{% for sub in folder.descendants -%}
### {{ sub.path }}

{% for group in sub.labelGroups -%}
#### {{ group.label }}

{% for annotation in group.annotations -%}
${MARKDOWN_ENTRY}
{% endfor %}
{% endfor -%}
{% endfor -%}
{% endfor -%}
{% if hasUngrouped -%}
## Ungrouped

{% for group in ungroupedLabelGroups -%}
### {{ group.label }}

{% for annotation in group.annotations -%}
${MARKDOWN_ENTRY}
{% endfor %}
{% endfor -%}
{% endif -%}
`,
};

// -------------------------------------------------------------------- HTML

const HTML_ENTRY = `<li><span class="ac-swatch" data-color="{{ annotation.color | html }}"></span>{{ annotation | entry }}
{%- if annotation.showComment %}<div class="ac-comment">{{ annotation.comment | html }}</div>{% endif %}</li>`;

export const HTML_PRESET: TemplatePreset = {
  ...HTML_OUTPUT,
  id: "html",
  label: "HTML",
  source: "built-in",
  copyName: "HTML",
  template: `<h1>{{ title | html }}</h1>
{% for folder in folders -%}
<section><h2>{{ folder.path | html }}</h2>
{% if folder.hasAnnotations -%}
<ul>
${entries("folder.annotations", HTML_ENTRY)}
</ul>
{% endif -%}
{% for sub in folder.descendants -%}
<section><h3>{{ sub.path | html }}</h3>
{% if sub.hasAnnotations -%}
<ul>
${entries("sub.annotations", HTML_ENTRY)}
</ul>
{% endif -%}
</section>
{% endfor -%}
</section>
{% endfor -%}
{% if hasUngrouped -%}
<section><h2>Ungrouped</h2><ul>
${entries("ungrouped", HTML_ENTRY)}
</ul></section>
{% endif -%}
`,
};

// --------------------------------------------------------------------- TeX

const TEX_ENTRY = `\\item {{ annotation | entry }}
{% if annotation.showComment -%}
\\begin{itemize}
\\item \\textit{ {{ annotation.comment | tex }} }
\\end{itemize}
{% endif -%}`;

function texList(list: string): string {
  return `\\begin{itemize}
${entries(list, TEX_ENTRY)}
\\end{itemize}`;
}

const TEX_DOCUMENT_START = `{{ preamble }}

\\begin{document}

\\begin{center}{\\Large\\bfseries {{ title | tex }} }\\end{center}

`;

// A page break goes before every top-level group but the first, and before
// Ungrouped when any group precedes it.
const TEX_GROUP_BREAK = `{% if pageBreak and forloop.first == false -%}
\\newpage
{% endif -%}`;

const TEX_UNGROUPED_BREAK = `{% if pageBreak and hasFolders -%}
\\newpage
{% endif -%}`;

export const TEX_PRESET: TemplatePreset = {
  ...TEX_OUTPUT,
  id: "tex",
  label: "TeX (LaTeX)",
  source: "built-in",
  copyName: "TeX",
  template: `${TEX_DOCUMENT_START}{% for folder in folders -%}
${TEX_GROUP_BREAK}
\\section*{ {{ folder.path | tex }} }
{% if folder.hasAnnotations -%}
${texList("folder.annotations")}
{% endif -%}
{% for sub in folder.descendants -%}
\\subsection*{ {{ sub.path | tex }} }
{% if sub.hasAnnotations -%}
${texList("sub.annotations")}
{% endif -%}
{% endfor %}
{% endfor -%}
{% if hasUngrouped -%}
${TEX_UNGROUPED_BREAK}
\\section*{Ungrouped}
${texList("ungrouped")}
{% endif %}
\\end{document}
`,
};

export const TEX_LABELS_PRESET: TemplatePreset = {
  ...TEX_OUTPUT,
  id: "tex-labels",
  label: "TeX (LaTeX) — Group > Label",
  source: "built-in",
  copyName: "TeX by label",
  template: `${TEX_DOCUMENT_START}{% for folder in folders -%}
${TEX_GROUP_BREAK}
\\section*{ {{ folder.path | tex }} }
{% for group in folder.labelGroups -%}
\\subsection*{ {{ group.label | tex }} }
${texList("group.annotations")}
{% endfor -%}
{% for sub in folder.descendants -%}
\\subsection*{ {{ sub.path | tex }} }
{% for group in sub.labelGroups -%}
\\subsubsection*{ {{ group.label | tex }} }
${texList("group.annotations")}
{% endfor -%}
{% endfor %}
{% endfor -%}
{% if hasUngrouped -%}
${TEX_UNGROUPED_BREAK}
\\section*{Ungrouped}
{% for group in ungroupedLabelGroups -%}
\\subsection*{ {{ group.label | tex }} }
${texList("group.annotations")}
{% endfor -%}
{% endif %}
\\end{document}
`,
};

export const TEMPLATE_PRESETS: readonly TemplatePreset[] = [
  MARKDOWN_PRESET,
  MARKDOWN_LABELS_PRESET,
  HTML_PRESET,
  TEX_PRESET,
  TEX_LABELS_PRESET,
];
