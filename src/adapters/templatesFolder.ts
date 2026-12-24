/**
 * Disk access for the user's templates folder — the folder picked in Settings.
 * Files are read on every export, never cached, and an existing file is never
 * overwritten.
 */
import { isTemplateFile } from "../core/userTemplates.js";
import type { TemplateFile } from "../core/userTemplates.js";

export interface TemplateFolderContents {
  readonly files: readonly TemplateFile[];
  /** Files that exist but could not be read, as "name: reason". */
  readonly failures: readonly string[];
}

/**
 * Create the folder when it is missing. Its parent must exist: recreating a
 * whole path would hide an unmounted drive or a moved vault.
 */
export async function ensureTemplatesFolder(folder: string): Promise<void> {
  await IOUtils.makeDirectory(folder, { createAncestors: false, ignoreExisting: true });
}

export async function readTemplatesFolder(
  folder: string,
): Promise<TemplateFolderContents> {
  const files: TemplateFile[] = [];
  const failures: string[] = [];
  for (const path of await IOUtils.getChildren(folder)) {
    const name = PathUtils.filename(path);
    if (!isTemplateFile(name)) {
      continue;
    }
    try {
      files.push({ name, source: await IOUtils.readUTF8(path) });
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files, failures };
}

/** Names of everything in the folder, for choosing a free file name. */
export async function listFileNames(folder: string): Promise<string[]> {
  return (await IOUtils.getChildren(folder)).map((path) => PathUtils.filename(path));
}

/** Write a new template. Fails rather than replacing a file of the same name. */
export async function writeNewTemplate(
  folder: string,
  name: string,
  source: string,
): Promise<void> {
  await IOUtils.writeUTF8(PathUtils.join(folder, name), source, { mode: "create" });
}

/** Show the folder in Finder / Explorer. */
export function openFolder(folder: string): void {
  Zotero.launchFile(folder);
}
