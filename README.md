# Annotation Compositor

[![GitHub release](https://img.shields.io/github/v/release/jsglazer/annotation-compositor?logo=github)](https://github.com/jsglazer/annotation-compositor/releases) [![License](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/jsglazer/annotation-compositor/blob/main/LICENSE) [![Made with Claude](https://img.shields.io/badge/Made_with-Claude-D97756?logo=anthropic)](https://claude.ai) [![Gemini Flash Antigravity](https://img.shields.io/badge/Gemini%20Flash-Antigravity-4f86f7?logo=google-gemini&logoColor=white)](https://github.com/google-gemini) [![CI](https://github.com/jsglazer/annotation-compositor/actions/workflows/ci.yml/badge.svg)](https://github.com/jsglazer/annotation-compositor/actions/workflows/ci.yml) [![CodeQL](https://github.com/jsglazer/annotation-compositor/actions/workflows/codeql.yml/badge.svg)](https://github.com/jsglazer/annotation-compositor/actions/workflows/codeql.yml) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/jsglazer/annotation-compositor/badge)](https://securityscorecards.dev/viewer/?uri=github.com/jsglazer/annotation-compositor)

A Zotero plugin that adds a folder/subfolder organisation layer over the annotations of a single item. Zotero's annotation sidebar is a flat list; once a PDF carries a few hundred highlights, that list stops being usable. Annotation Compositor gives those annotations a tree — with multi-membership, colour-driven auto-assignment, a per-item sticky folder, and templated export — without a sidecar database and without touching the PDF.

## How it works

Group membership is stored as ordinary Zotero tags under a configurable prefix (`grp/Methods/Sampling`). That choice does a lot of work:

- **Many-to-many for free.** One annotation can live in as many folders as you like.
- **Sync-native.** Group tags travel through ordinary Zotero sync; there is no separate store to keep in step.
- **Never out of date.** The tree is parsed from the tags at render time, so it cannot drift away from the annotations it describes.

Group tags are **automatic (type 1)** tags by default. Zotero's _Delete Automatic Tags in This Library_ command removes automatic tags in bulk, group tags included; a preference can switch to manual (type 0) tags, which that command ignores. Switching the preference only affects newly-written tags; existing group tags keep the type they were written with.

## Features

- **Groups panel** in the item pane — nested folder tree with member counts and colour swatches, a collapsible derived _Ungrouped_ bucket, and expand/collapse all. The filters sit on their own row under the toolbar buttons: the text filter applies one second after you stop typing (Enter or clearing the box applies it at once) and keeps focus while you type. Pinned as the item pane's default view on startup (toggleable), so it opens instead of Info in the library and, from 1.0.17, in PDF tabs
- **Compact annotation rows** — each row shows the first 50 characters of the annotation text followed by "…" (shorter text is shown whole), then the page in parentheses, e.g. `campaign finance scores (CFscores) (367)`. Hovering a shortened row shows the full text in a tooltip. Only the panel is shortened: copy and every export always use the full text
- **Annotation-type filter** — show only highlights, only underlines, only notes, and so on; every row also carries a one-glyph type mark, so a highlight and an underline are never two identical lines of text
- **Colour filter** — Yellow, Red and Blue toggle buttons in the filter row show only annotations of those colours; any combination can be on at once, and **×** clears them. The filter applies to every folder and follows you from item to item until cleared (it resets when Zotero restarts)
- **Keyboard navigation** — with the panel focused, **↑/↓** step to the previous/next annotation (Shift extends the selection) and the reader jumps there just as a click does; focus comes back to the panel after the jump so you can keep stepping. The `arrowKeysScroll` preference restores plain scrolling
- **Multi-folder membership** — an annotation belongs to every folder you put it in
- **Drag and drop** — dragging an annotation onto a folder **moves** it (adds the destination, removes the source, in one transaction); **⌘-drag** (Alt elsewhere) **adds** without removing. Dragging a folder onto another nests it — that folder and its whole subtree — and dropping it on the empty space below the tree returns it to the top level. The folder context menu carries the same moves for anyone who would rather not drag
- **Folder operations** — create, rename, delete and reparent, executed as transactional tag-path rewrites across every affected annotation, each preceded by a snapshot
- **Multi-select** — Shift-click selects a contiguous range of annotations; ⌘-click on macOS (Ctrl-click on Windows/Linux) adds or removes one row at a time. Drag, the right-click menu (Copy, Delete, Add to folder) and drop targets act on the whole selection
- **Click to navigate** — clicking an annotation row opens the reader (if it isn't already open, or brings its tab to the front if it is) and scrolls to it (toggleable); double-click copies `{text} (Color: page)` — e.g. `hypothesis are critical (Yellow: 25)` — plus the comment, if any, on the next line, to the clipboard, with no blank lines. `Color` uses a custom per-color label from the optional [Enhanced Notes](https://github.com/jsglazer/enhanced-notes) plugin when one is set, falling back to Zotero's built-in color name. The label lookup uses the port in Zotero's `httpServer.port` preference (23119 unless you changed it)
- **Selection sync** — clicking a highlight in the reader text or in Zotero's own native annotations sidebar selects and scrolls to the matching row in the Groups panel, in both directions, and moves keyboard focus to the panel so the arrow keys carry on from there
- **Reader context menu** — "Add to group ▸" on right-click, nested when the reader supports submenus and flat `A > B > C` labels when it does not. Above 25 folders the menu collapses to a recents list plus a modal picker. Works for PDFs in group libraries as well as My Library (from 1.0.16)
- **Panel context menu** — right-click an annotation for **Copy**, **Delete…**, **Add to: _folder_** or **Add to new folder…**; with several annotations selected these act on all of them (**Copy 3 Annotations**, **Delete 3 Annotations…**). Right-clicking a row outside the selection selects that row first. Copy puts every annotation on the clipboard in on-screen order, one after another with no blank lines, in the same format as double-click. Delete is permanent, as in Zotero's own reader, asks first, and skips annotations that are read-only or stored in the PDF file itself. Right-click a folder for Rename / New subfolder / Move / Delete / Pin as sticky group. Both menus open at the cursor. Folders you have just created and not yet filled appear in these menus too, even though an empty folder has no tag to be found by
- **Colour rules** — map an annotation colour to one or more folders, library-wide with optional per-item overrides. Rules fire at creation time only and are purely additive
- **Sticky group** — pin a folder to an item so that item's new annotations join it automatically; the pinned folder is marked 📌 in the tree, the new-folder dialog can pin as it creates, and the pin is optionally persisted across sessions
- **Settings sync** — preferences ride along with your Zotero account in a tagged standalone note (“Annotation Compositor settings”, tag `_annotation-compositor-settings`) in My Library, so a second machine picks up your prefix, templates and colours through ordinary Zotero sync. On the first machine the note is created about a minute after startup, giving Zotero's own startup sync time to bring down an existing note first; if two machines ever create one each, the newest wins and the other goes to the Trash. Leave the note in place. Pinned folders stay local, as working state rather than a setting. A change made just before quitting Zotero is kept: it is pushed on quit, and if that push does not finish, the next startup pushes it instead of adopting the older note. (Zotero's synced-settings store is not usable for this: its server rejects unknown keys and fails the whole sync, which is what 1.0.8 and earlier ran into. 1.0.9 removes the leftover key automatically.)
- **Templated export** — templates are written in [Liquid](https://liquidjs.com/) (from 1.0.19; earlier versions used Mustache, which is no longer supported). Five are built in: **Markdown**, **Markdown — Group > Label**, **HTML**, **TeX (LaTeX)** and **TeX (LaTeX) — Group > Label**; add your own in a [templates folder](#your-own-templates). The _Group > Label_ templates split each folder's annotations under one heading per colour label (e.g. _Methods → Definition_, _Methods → Key point_). Include-subfolders and include-ungrouped toggles (only asked when they would change the result, so an item whose annotations are all still Ungrouped exports straight away), ordering by `annotationSortIndex`, defaulting to file (clipboard is the other option); the default template from Settings is pre-selected in the export dialog, which also says whether each template is built in or from your folder. The document title uses the item's Better BibTeX citation key when one is available, falling back to its display title. **⤓** exports the selected folders (all of them when none is selected); **⇊ Export all** exports every folder with its subfolders plus Ungrouped, asking only for the template and the destination
- **Customisable entry format** — one format line (Settings → Annotation Compositor → _Entry format_) decides how every annotation is written in every built-in template, and wherever your own templates use the `entry` filter. Placeholders: `{text}`, `{page}`, `{label}`, `{comment}`, `{type}`, `{color}`, `{author}`, `{date}`, `{tags}`, `{index}`. `{label, page}` joins whichever of those values are non-empty with the separator you write; `[ … ]` marks an optional part that is dropped when its placeholders are empty (`\[` / `\]` for literal brackets). Examples: `{page} - {text}` → `25 - hypothesis are critical`; `{text} ({page})`; `{label, page} - {text}` → `Yellow, 25 - hypothesis are critical`. The default, `{text} ({label}[: {page}])`, gives the same `{text} (Color: page)` line as double-click copy. Values are escaped for the output (HTML, TeX) while the format's own text is written as typed, so TeX markup such as `\textbf{{label}}: {text}` works. When the format contains `{comment}`, templates stop adding their own comment line
- **Colour-label filter** — _Only include_ or _Exclude_ a comma-separated list of colour labels (e.g. `Definition, Yellow`) in every export. A label matches the custom [Enhanced Notes](https://github.com/jsglazer/enhanced-notes) name or the built-in colour name, ignoring case
- **TeX export** — a standalone, compilable LaTeX document: the preamble from Settings, then `\begin{document}`, the title, one `\section*` per top-level folder (`\subsection*` for subfolders; colour labels one level down in the _Group > Label_ preset), `itemize` lists of entries with comments as nested italic items, and `\end{document}`. All annotation text, labels and folder names are TeX-escaped. The preamble is editable in Settings; the shipped default is a Pandoc-style `Pre.tex` (`article`, 12pt, letterpaper, 0.75in geometry, fancyhdr header with the title and footer with _page X of Y_ and a date/time stamp). `$title$` in the preamble becomes the item's title, and a preamble without a `\documentclass` line (such as a Pandoc `-H` header file) gets `\documentclass[12pt,letterpaper]{article}` added. An option starts every top-level group, and Ungrouped, on a new page
- **Snapshots** — a rolling JSON snapshot is written before every group-tag write, to `<Zotero data directory>/annotation-compositor/snapshots/<libraryID>_<itemKey>/`. The last 20 snapshots before your own changes are kept per item, and the last 10 taken before automatic filing (colour rules, sticky folder) are kept separately, so a reading session of auto-filed highlights never pushes out the snapshot from before a mistake. Restoring after a tag-prefix change restores under the current prefix. **Restore previous grouping…** (Settings → Annotation Compositor) shows a diff preview before it writes, and is the undo path. It acts on the item whose PDF is open in the current reader tab, or the item selected in your library

## Installation

**Requires Zotero 7 or later** (`strict_min_version` 7.0, `strict_max_version` 10.*; Zotero 10 is supported from 1.0.11).

1. Download `annotation-compositor.xpi` from the [releases page](https://github.com/jsglazer/annotation-compositor/releases)
2. In Zotero: **Tools → Plugins → gear icon → Install Plugin From File**
3. Select the downloaded `.xpi` and restart Zotero

## Troubleshooting

If Zotero's own Tags, Related, Notes or Libraries and Collections sections lose their **+** button on an editable item, the Groups panel puts them back to editable and writes an `[annotation-compositor] editable pane had read-only sections` entry to Zotero's error console (once per session; every occurrence goes to Help → Debug Output Logging). If **+** is missing and no such entry appears, please open an issue saying which sections and which pane (library or reader).

If a folder operation, export or automatic filing fails (a full disk, a locked database), the panel shows an _… failed_ notification with the reason and logs the error to Zotero's error console, then repaints so it shows what was actually saved.

## Folder names

The path separator `/` is reserved, so a folder name may not contain it. Names are trimmed, case-sensitive, may not be empty, and folders nest at most four levels below the prefix. There is no escaping scheme — tags stay readable in Zotero's own tag UI.

## Your own templates

Pick a folder in Settings → Annotation Compositor → _Templates folder_ (inside an Obsidian vault works well). Until you do, only the built-in templates are offered. The quickest start is the last row of the export dialog, _Copy a built-in template to my folder…_, which writes an editable copy and never overwrites a file. _Open templates folder_ in Settings shows the folder. The files are read again at every export, so an edit applies straight away. If the folder itself goes missing it is created again, as long as its parent folder exists. The folder is set separately on each computer.

The file name says what a template produces:

| File name                           | Output                                                               | `entry` escapes for       |
| ----------------------------------- | -------------------------------------------------------------------- | ------------------------- |
| `Notes.md.liquid` or `Notes.liquid` | Markdown                                                             | nothing                   |
| `Page.html.liquid`                  | HTML                                                                 | HTML                      |
| `Handout.tex.liquid`                | LaTeX, with the preamble from Settings available as `{{ preamble }}` | LaTeX                     |
| `_row.md.liquid`                    | A partial for other templates; not offered for export                | the template that uses it |

A minimal template:

```liquid
# {{ title }}

{% for folder in folders %}
## {{ folder.path }}
{% for annotation in folder.annotations %}
- {{ annotation | entry }}
{%- endfor %}
{% endfor %}
```

**Filters.** All [standard Liquid filters](https://liquidjs.com/filters/overview.html) work, plus three: `entry` writes an annotation through your entry format, `tex` escapes a value for LaTeX, and `html` escapes one for HTML. Nothing else is escaped for you, so write `{{ folder.path | tex }}` in a TeX template.

**Data.** `title`, `folders`, `ungrouped`, `ungroupedLabelGroups`, `hasFolders`, `hasUngrouped`, `pageBreak` (the Settings option), `totalCount` and, in TeX, `preamble`.

- A folder has `name`, `path`, `depth`, `count`, `totalCount`, `annotations`, `labelGroups`, `folders` (its direct subfolders), `descendants` (every folder below it, as one flat list), `hasAnnotations` and `hasFolders`.
- A label group has `label`, `color`, `count` and `annotations`.
- An annotation has `text`, `comment`, `pageLabel`, `colorLabel`, `color`, `type`, `authorName`, `dateModified`, `tags`, `index`, `hasText`, `hasComment` and `showComment` (false when your entry format already prints the comment).

Group by any property, here the page:

```liquid
{% assign pages = folder.annotations | group_by: "pageLabel" %}
{% for page in pages %}
### Page {{ page.name }}
{% for annotation in page.items %}
- {{ annotation.text }}
{%- endfor %}
{% endfor %}
```

Start every folder but the first on a new page in TeX:

```liquid
{% for folder in folders %}
{% if forloop.first == false %}\newpage{% endif %}
\section*{ {{ folder.path | tex }} }
{% endfor %}
```

Walk nested folders with a partial that renders itself. `_folder.md.liquid`:

```liquid
{{ folder.name }} ({{ folder.count }})
{% for sub in folder.folders %}{% render "_folder.md", folder: sub %}{% endfor %}
```

Use it with `{% render "_folder.md", folder: folder %}`. A rendered partial sees only what you pass to it.

Two things to watch for: in Liquid an empty string counts as true, so test `hasComment` rather than `comment`; and in TeX keep a space between a TeX brace and a Liquid tag (`\section*{ {{ title | tex }} }`), and wrap TeX that itself contains `{%` or `{{` in `{% raw %}…{% endraw %}`. A faulty template stops the export with a message naming the template and the line.

## Preferences

| Preference                                              | Default                      | What it does                                                                                                 |
| ------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `tagPrefix`                                             | `grp`                        | Namespace for group tags. Changing it runs a confirm-gated, snapshot-backed migration                        |
| `tagType`                                               | `1` (automatic)              | Manual or automatic tags for group membership                                                                |
| `navigateOnClick`                                       | `true`                       | Clicking an annotation row scrolls the reader to it                                                          |
| `arrowKeysScroll`                                       | `false`                      | ↑/↓ scroll the panel instead of stepping to the previous/next annotation                                     |
| `persistStickyGroup`                                    | `true`                       | Remember each item's pinned folder across sessions                                                           |
| `stickyOnCreate`                                        | `false`                      | Pre-tick "pin as sticky folder" in the new-folder dialog                                                     |
| `pinGroupsPanel`                                        | `true`                       | Open items on the Groups panel: in the library (re-pinned on every startup) and in each newly opened PDF tab |
| `syncSettings`                                          | `true`                       | Mirror these settings into a synced note so they follow your account                                         |
| `useCustomSelectionColor` / `selectionColor`            | `false` / `#2ea8e5`          | Override the selected-row background with a custom highlight color                                           |
| `templateId` / `includeSubfolders` / `includeUngrouped` | `markdown` / `true` / `true` | Export defaults                                                                                              |
| `templatesFolder`                                       | empty                        | Folder with your own `.liquid` templates; set per computer, not synced                                       |
| `entryFormat`                                           | `{text} ({label}[: {page}])` | How each exported annotation is written, by the `entry` filter                                               |
| `labelFilterMode` / `labelFilter`                       | `off` / empty                | Export only, or all but, the listed colour labels                                                            |
| `texPageBreak`                                          | `false`                      | TeX export starts each top-level group on a new page                                                         |
| `texPreamble`                                           | Pandoc-style `Pre.tex`       | Everything before `\begin{document}` in a TeX export; `$title$` is substituted                               |

The preferences pane shows the installed version at the top.

## Development

```bash
npm install
npm test          # Vitest: the pure core, plus Zotero-facing modules against a mocked Zotero
npm run typecheck # tsc --noEmit
npm run build     # type-check, bundle, and pack the .xpi into build/
npm start         # run against a development Zotero profile
```

The codebase is split so that the interesting logic is testable without launching Zotero:

- `src/core/` — pure modules with **zero** Zotero or DOM references: tag-path grammar, tree derivation, the rewrite/diff engine, colour rules, the template engine, the entry-format and label-filter rules, the TeX preamble, the export model, snapshot serialisation, the context-menu model, and the notifier loop guard. Everything here takes plain objects and returns plain objects
- `src/adapters/` — the only files that touch Zotero: the toolkit facade, annotation reading, the transactional tag writer, the snapshot path provider, library-qualified item keys, reader navigation, prompts, and the reader context menu
- `src/modules/` — feature glue: the item-pane panel (`panel.ts` renders and handles gestures; `panelState.ts`, `panelDrag.ts` and `panelCommands.ts` hold its state, drag payloads and commands), notifier subscription, snapshot store, export/restore flows, settings sync, preferences, and `safeRun.ts`, through which every background task reports its failures
- `test/` — Vitest suites covering the core modules, plus integration tests for the tag writer, notifier, group service, settings sync, reader menu and snapshot store against the in-memory Zotero in `test/zoteroMock.ts`

Three invariants hold everywhere by construction: every multi-annotation tag write goes through one `Zotero.DB.executeTransaction` in `src/adapters/tagWriter.ts`, every write is preceded by a snapshot taken in `src/modules/groupService.ts`, and operations on the same item run one at a time, each on the result of the one before.

## Reference projects

- [`zotero/make-it-red`](https://github.com/zotero/make-it-red) — official bootstrap structure
- [`windingwind/zotero-plugin-template`](https://github.com/windingwind/zotero-plugin-template) — build tooling
- [`windingwind/zotero-plugin-toolkit`](https://github.com/windingwind/zotero-plugin-toolkit) — item pane, menu and notifier helpers
- [`harttle/liquidjs`](https://github.com/harttle/liquidjs) — the Liquid template engine
- [`windingwind/zotero-actions-tags`](https://github.com/windingwind/zotero-actions-tags) — prior art for tag-driven annotation workflows

## License

MIT — see [LICENSE](LICENSE).
