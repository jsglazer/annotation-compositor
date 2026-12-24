/**
 * The templates an export can use: the built-in presets plus the `.liquid`
 * files in the folder picked in Settings. Built-ins stay available whatever
 * happens to that folder.
 */
import { TEMPLATE_PRESETS } from "../core/defaultTemplates.js";
import type { ExportTemplate, TemplatePreset } from "../core/defaultTemplates.js";
import {
  NO_USER_TEMPLATES,
  buildUserTemplates,
  copyFileName,
  describeTemplate,
} from "../core/userTemplates.js";
import type { UserTemplates } from "../core/userTemplates.js";
import {
  ensureTemplatesFolder,
  listFileNames,
  openFolder,
  readTemplatesFolder,
  writeNewTemplate,
} from "../adapters/templatesFolder.js";
import { getTemplatesFolder, setTemplatesFolder } from "./prefs.js";
import { reportFailure } from "./safeRun.js";

/** Marks the menu entries this module added to the Settings template list. */
const USER_ITEM_CLASS = "ac-user-template";

export interface AvailableTemplates {
  readonly templates: readonly ExportTemplate[];
  readonly partials: UserTemplates["partials"];
}

/** Read the folder afresh. Problems are reported; the built-ins are always returned. */
export async function loadTemplates(): Promise<AvailableTemplates> {
  const folder = getTemplatesFolder();
  let user = NO_USER_TEMPLATES;
  if (folder !== null) {
    try {
      await ensureTemplatesFolder(folder);
      const { files, failures } = await readTemplatesFolder(folder);
      user = buildUserTemplates(files);
      if (failures.length > 0) {
        reportFailure("Reading some templates", new Error(failures.join("; ")));
      }
    } catch (error) {
      reportFailure("Reading the templates folder", error);
    }
  }
  return {
    templates: [...TEMPLATE_PRESETS, ...user.templates],
    partials: user.partials,
  };
}

/** Ask for the templates folder. Returns `null` when the user cancels. */
export async function chooseTemplatesFolder(): Promise<string | null> {
  const folder = await ztoolkit.pickFolder("Choose your templates folder");
  if (folder === false) {
    return null;
  }
  setTemplatesFolder(folder);
  return folder;
}

/** The templates folder, asking for one first when none is set. */
async function requireTemplatesFolder(): Promise<string | null> {
  const folder = getTemplatesFolder() ?? (await chooseTemplatesFolder());
  if (folder !== null) {
    await ensureTemplatesFolder(folder);
  }
  return folder;
}

/** Copy a preset into the templates folder. Returns the new file's name. */
export async function copyPreset(preset: TemplatePreset): Promise<string | null> {
  const folder = await requireTemplatesFolder();
  if (folder === null) {
    return null;
  }
  const name = copyFileName(preset, await listFileNames(folder));
  await writeNewTemplate(folder, name, preset.template);
  return name;
}

export async function openTemplatesFolder(): Promise<void> {
  const folder = await requireTemplatesFolder();
  if (folder !== null) {
    openFolder(folder);
  }
}

/**
 * List the user's templates after the built-ins in the Settings menu. Zotero
 * selects the stored default itself once its entry appears.
 */
export async function fillTemplateMenu(doc: Document): Promise<void> {
  const { templates } = await loadTemplates();
  const popup = doc.querySelector("#annotationcompositor-pref-templateId menupopup");
  if (popup === null) {
    return;
  }
  popup.querySelectorAll(`.${USER_ITEM_CLASS}`).forEach((entry) => entry.remove());
  for (const template of templates) {
    if (template.source === "user") {
      const entry = doc.createXULElement("menuitem");
      entry.setAttribute("class", USER_ITEM_CLASS);
      entry.setAttribute("value", template.id);
      entry.setAttribute("label", describeTemplate(template));
      popup.append(entry);
    }
  }
}
