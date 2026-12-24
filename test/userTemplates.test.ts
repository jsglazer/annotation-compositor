import { describe, expect, it } from "vitest";
import {
  MARKDOWN_PRESET,
  TEMPLATE_PRESETS,
  TEX_PRESET,
} from "../src/core/defaultTemplates.js";
import {
  buildUserTemplates,
  copyFileName,
  describeTemplate,
  isTemplateFile,
} from "../src/core/userTemplates.js";

const file = (name: string, source = ""): { name: string; source: string } => ({
  name,
  source,
});

describe("template file names", () => {
  it.each([
    ["Handout.tex.liquid", "Handout", "tex", "tex"],
    ["Page.HTML.liquid", "Page", "html", "html"],
    ["My notes.md.liquid", "My notes", "md", "none"],
    ["Plain.liquid", "Plain", "md", "none"],
    ["v1.2.liquid", "v1.2", "md", "none"],
    ["x.constructor.liquid", "x.constructor", "md", "none"],
  ])("%s", (name, label, extension, escape) => {
    const [template] = buildUserTemplates([file(name, "src")]).templates;
    expect(template).toMatchObject({ label, extension, escape, template: "src" });
    expect(template.id).toBe(`user:${name}`);
  });

  it("gives only TeX templates a preamble", () => {
    const { templates } = buildUserTemplates([file("a.tex.liquid"), file("b.md.liquid")]);
    expect(templates.map((t) => t.standaloneTex === true)).toEqual([true, false]);
  });

  it("ignores hidden files and other extensions", () => {
    const names = [".x.liquid", ".liquid", "notes.md", "a.liquid"];
    expect(names.filter(isTemplateFile)).toEqual(["a.liquid"]);
  });

  it("offers _files as partials only, under both spellings", () => {
    const { templates, partials } = buildUserTemplates([file("_row.md.liquid", "R")]);
    expect(templates).toEqual([]);
    expect(partials).toEqual({ "_row.md.liquid": "R", "_row.md": "R" });
  });

  it("says where a template comes from", () => {
    const [mine] = buildUserTemplates([file("Handout.tex.liquid")]).templates;
    expect(describeTemplate(mine)).toBe("Handout [TeX]  (my folder)");
    expect(describeTemplate(MARKDOWN_PRESET)).toBe("Markdown  (built-in)");
  });
});

describe("copies of presets", () => {
  it("never reuses a taken name, whatever its case", () => {
    expect(copyFileName(TEX_PRESET, [])).toBe("TeX.tex.liquid");
    expect(copyFileName(TEX_PRESET, ["tex.tex.liquid", "TeX 2.tex.liquid"])).toBe(
      "TeX 3.tex.liquid",
    );
  });

  it("come back from the folder with the preset's own output type", () => {
    for (const preset of TEMPLATE_PRESETS) {
      const [copy] = buildUserTemplates([
        file(copyFileName(preset, []), preset.template),
      ]).templates;
      expect(copy).toMatchObject({
        extension: preset.extension,
        escape: preset.escape,
        template: preset.template,
      });
      expect(copy.standaloneTex).toBe(preset.standaloneTex);
    }
  });
});
