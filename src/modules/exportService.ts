/**
 * Template-driven export of selected folders to clipboard or file.
 *
 * The rendering is pure (`core/exportModel.ts` + `core/template.ts`); this
 * module only gathers choices and delivers the result. The only files it writes
 * are the export itself, at the path the user picked in the file picker, and a
 * copy of a built-in template in the user's templates folder when asked.
 */
import { buildExportContext } from "../core/exportModel.js";
import { renderTemplate, TemplateError } from "../core/template.js";
import { MARKDOWN_PRESET, TEMPLATE_PRESETS } from "../core/defaultTemplates.js";
import { renderPreamble } from "../core/texPreamble.js";
import type { ExportTemplate } from "../core/defaultTemplates.js";
import { describeTemplate } from "../core/userTemplates.js";
import type { FolderPath } from "../core/types.js";
import { confirm, select } from "../adapters/dialogs.js";
import { getCitationKey } from "../adapters/citation.js";
import { getCustomColorLabels } from "../adapters/colorLabels.js";
import type { GroupService } from "./groupService.js";
import { groupPaths } from "../core/path.js";
import { reportFailure } from "./safeRun.js";
import { copyPreset, loadTemplates } from "./templateService.js";
import {
  getEntryFormat,
  getLabelFilter,
  getTagPrefix,
  getTemplateId,
  getTexPageBreak,
  getTexPreamble,
  setIncludeSubfolders,
  setIncludeUngrouped,
  setTemplateId,
} from "./prefs.js";

/** The citable bibliography item for `item` — itself, or its regular parent. */
function citableItem(item: Zotero.Item): Zotero.Item {
  if (item.isRegularItem()) {
    return item;
  }
  return item.parentItem ?? item;
}

/** Citation key when Better BibTeX has one, otherwise the display title. */
function exportTitle(item: Zotero.Item): string {
  return getCitationKey(citableItem(item)) ?? item.getDisplayTitle();
}

interface ChosenTemplate {
  readonly template: ExportTemplate;
  readonly partials: Readonly<Record<string, string>>;
}

/** Let the user copy a built-in into their templates folder. */
async function copyBuiltIn(): Promise<void> {
  const index = select(
    "Copy a built-in template",
    "Copy to your templates folder:",
    TEMPLATE_PRESETS.map((preset) => preset.label),
  );
  if (index === null) {
    return;
  }
  try {
    const name = await copyPreset(TEMPLATE_PRESETS[index]);
    if (name !== null) {
      ztoolkit.notify("Annotation Compositor", `Copied to ${name}.`);
    }
  } catch (error) {
    reportFailure("Copying the template", error);
  }
}

/**
 * Ask which template to use. The folder is read each time the list is shown, so
 * a copy just made is in it. The default from Settings is listed first, which
 * makes it the dialog's pre-selected choice.
 */
async function chooseTemplate(): Promise<ChosenTemplate | null> {
  for (;;) {
    const { templates, partials } = await loadTemplates();
    const preferredId = getTemplateId();
    const preferred =
      templates.find((template) => template.id === preferredId) ?? MARKDOWN_PRESET;
    const ordered = [
      preferred,
      ...templates.filter((template) => template.id !== preferred.id),
    ];
    const index = select("Export annotations", "Template:", [
      ...ordered.map(describeTemplate),
      "Copy a built-in template to my folder…",
    ]);
    if (index === null) {
      return null;
    }
    if (index < ordered.length) {
      return { template: ordered[index], partials };
    }
    await copyBuiltIn();
  }
}

export class ExportService {
  constructor(private readonly service: GroupService) {}

  /** Render `selectedPaths` and return the text, without any UI. */
  async render(
    item: Zotero.Item,
    selectedPaths: readonly FolderPath[],
    { template, partials }: ChosenTemplate,
    includeSubfolders: boolean,
    includeUngrouped = false,
  ): Promise<string> {
    const colorLabels = await getCustomColorLabels();
    const title = exportTitle(item);
    const entryFormat = getEntryFormat();
    const context = buildExportContext(this.service.load(item).records, getTagPrefix(), {
      selectedPaths,
      includeSubfolders,
      includeUngrouped,
      title,
      colorLabels,
      entryFormat,
      labelFilter: getLabelFilter(),
      pageBreak: getTexPageBreak(),
    });
    const preamble =
      template.standaloneTex === true ? renderPreamble(getTexPreamble(), title) : "";
    return renderTemplate(
      template.template,
      { ...context, preamble },
      { partials, entryFormat, escape: template.escape },
    );
  }

  /**
   * Full interactive export flow. With `all`, every folder (subfolders nested)
   * plus the Ungrouped bucket is exported without asking which to include.
   */
  async run(
    item: Zotero.Item,
    selectedPaths: readonly FolderPath[],
    options: { all?: boolean } = {},
  ): Promise<void> {
    const records = this.service.load(item).records;
    const hasUngrouped = records.some(
      (record) => groupPaths(record.tags, getTagPrefix()).length === 0,
    );
    // An item whose annotations are all still Ungrouped has no folders, which
    // used to stop the export with "No folders to export" even though there
    // was plenty to export.
    if (selectedPaths.length === 0 && !hasUngrouped) {
      ztoolkit.notify("Annotation Compositor", "Nothing to export.", false);
      return;
    }
    const chosen = await chooseTemplate();
    if (chosen === null) {
      return;
    }
    const { template } = chosen;
    setTemplateId(template.id);

    // Questions that cannot change the result are not asked: there are no
    // subfolders to include when nothing but Ungrouped is being exported, and
    // Ungrouped is the whole export when there are no folders at all.
    let includeSubfolders = true;
    let includeUngrouped = hasUngrouped;
    if (options.all !== true) {
      if (selectedPaths.length > 0) {
        includeSubfolders = confirm(
          "Export annotations",
          "Include subfolders of the selected folders?",
        );
        setIncludeSubfolders(includeSubfolders);
        if (hasUngrouped) {
          includeUngrouped = confirm(
            "Export annotations",
            "Include ungrouped annotations?",
          );
          setIncludeUngrouped(includeUngrouped);
        }
      }
    }

    let output: string;
    try {
      output = await this.render(
        item,
        selectedPaths,
        chosen,
        includeSubfolders,
        includeUngrouped,
      );
    } catch (error) {
      // Anything but a template syntax error is a bug; say what it was instead
      // of a generic line, and leave the stack in the error console.
      if (!(error instanceof TemplateError)) {
        Zotero.logError(error as Error);
      }
      const message =
        error instanceof TemplateError
          ? `Template “${template.label}”: ${error.message}`
          : `The export failed: ${error instanceof Error ? error.message : String(error)}`;
      ztoolkit.notify("Annotation Compositor", message, false);
      return;
    }

    // "File…" listed first so it is the dialog's pre-selected default.
    const destination = select("Export annotations", "Send the result to:", [
      "File…",
      "Clipboard",
    ]);
    if (destination === null) {
      return;
    }
    if (destination === 1) {
      if (template.escape === "html") {
        ztoolkit.copyHTML(output, output);
      } else {
        ztoolkit.copyText(output);
      }
      ztoolkit.notify("Annotation Compositor", "Copied to clipboard.");
      return;
    }

    const suggestion = `${item.getDisplayTitle().replace(/[^\w\- ]+/g, "")}.${template.extension}`;
    const path = await ztoolkit.pickSaveFile("Export annotations", suggestion, [
      [template.label, `*.${template.extension}`],
    ]);
    if (path === false) {
      return;
    }
    // The only write outside the snapshot directory: a user-chosen file.
    await IOUtils.writeUTF8(path, output);
    ztoolkit.notify("Annotation Compositor", `Exported to ${PathUtils.filename(path)}.`);
  }
}
