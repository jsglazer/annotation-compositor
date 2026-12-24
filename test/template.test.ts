import { describe, expect, it } from "vitest";
import { TemplateError, renderTemplate } from "../src/core/template.js";
import { HTML_PRESET, MARKDOWN_PRESET } from "../src/core/defaultTemplates.js";
import { buildExportContext } from "../src/core/exportModel.js";
import { PREFIX, annotation, sampleAnnotations } from "./fixtures.js";

describe("liquid engine", () => {
  it("escapes only through the filters", () => {
    const context = { v: "<b> & 50%_{x}" };
    expect(renderTemplate("{{ v }}", context)).toBe("<b> & 50%_{x}");
    expect(renderTemplate("{{ v | html }}", context)).toBe("&lt;b&gt; &amp; 50%_{x}");
    expect(renderTemplate("{{ v | tex }}", context)).toBe(
      "\\textless{}b\\textgreater{} \\& 50\\%\\_\\{x\\}",
    );
  });

  it("renders missing values as empty, filtered or not", () => {
    expect(renderTemplate("[{{ no }}{{ no | tex }}{{ no | html }}]", {})).toBe("[]");
  });

  it("never re-parses Liquid syntax found in a value", () => {
    expect(renderTemplate("{{ v }}", { v: "{{ title }}{% if %}" })).toBe(
      "{{ title }}{% if %}",
    );
  });

  it("supports if, unless and forloop.first / forloop.last", () => {
    const out = renderTemplate(
      "{% for x in xs %}{% unless forloop.first %}, {% endunless %}{{ x }}{% if forloop.last %}.{% endif %}{% endfor %}",
      { xs: ["a", "b", "c"] },
    );
    expect(out).toBe("a, b, c.");
  });

  it("recurses through a partial that renders itself", () => {
    const tree = { name: "A", folders: [{ name: "A1", folders: [{ name: "A1a" }] }] };
    const out = renderTemplate(
      "{% render '_f', folder: root %}",
      { root: tree },
      {
        partials: {
          _f: "[{{ folder.name }}{% for f in folder.folders %}{% render '_f', folder: f %}{% endfor %}]",
        },
      },
    );
    expect(out).toBe("[A[A1[A1a]]]");
  });

  it("reports endless recursion instead of hanging", () => {
    expect(() =>
      renderTemplate("{% render 'a' %}", {}, { partials: { a: "{% render 'a' %}" } }),
    ).toThrow(/keeps rendering itself/);
  });

  it("reports an absurd loop instead of running it", () => {
    expect(() =>
      renderTemplate("{% for i in (1..999999999) %}x{% endfor %}", {}),
    ).toThrow(TemplateError);
  });

  it.each([
    ["an unclosed block", "{% if a %}x"],
    ["a misspelt filter", "{{ a | texx }}"],
    ["a missing partial", "{% render 'nope' %}"],
    ["entry on something that is no annotation", "{{ 'x' | entry }}"],
  ])("reports %s as a TemplateError", (_what, template) => {
    expect(() => renderTemplate(template, { a: 1 })).toThrow(TemplateError);
  });
});

describe("templates over the export model", () => {
  const RED = "#ff6666";
  const context = buildExportContext(
    [
      annotation("a", ["grp/A"], { text: "R&D", pageLabel: "3" }),
      annotation("b", ["grp/A"], { text: "two", pageLabel: "4", color: RED }),
      annotation("c", ["grp/B"], { text: "three", pageLabel: "3" }),
    ],
    PREFIX,
    { selectedPaths: [["A"], ["B"]], title: "Doc" },
  );

  it("entry applies the entry format and the output's escaping", () => {
    const template = "{{ folders[0].annotations[0] | entry }}";
    const entryFormat = "\\textbf{{text}} p. {page}";
    expect(renderTemplate(template, context, { entryFormat, escape: "tex" })).toBe(
      "\\textbf{R\\&D} p. 3",
    );
    expect(renderTemplate(template, context, { entryFormat: "{text}" })).toBe("R&D");
  });

  it("group_by groups annotations by any property", () => {
    const out = renderTemplate(
      "{% assign groups = folders[0].annotations | group_by: 'colorLabel' %}{% for g in groups %}{{ g.name }}={{ g.items.size }};{% endfor %}",
      context,
    );
    expect(out).toBe("Yellow=1;Red=1;");
  });

  it("puts a page break before every folder but the first", () => {
    const out = renderTemplate(
      "{% for f in folders %}{% if forloop.first == false %}\\newpage {% endif %}{{ f.name }} {% endfor %}",
      context,
    );
    expect(out).toBe("A \\newpage B ");
  });
});

describe("shipped Markdown preset", () => {
  it("renders the shipped Markdown preset in annotationSortIndex order", () => {
    const annotations = [
      annotation("z", ["grp/A"], { sortIndex: "00005|000000|00000", text: "second" }),
      annotation("y", ["grp/A"], { sortIndex: "00001|000000|00000", text: "first" }),
      annotation("x", ["grp/A/B"], { sortIndex: "00002|000000|00000", text: "child" }),
    ];
    const context = buildExportContext(annotations, PREFIX, {
      selectedPaths: [["A"]],
      includeSubfolders: true,
      title: "Doc",
    });
    const out = renderTemplate(MARKDOWN_PRESET.template, context);
    expect(out.indexOf("first")).toBeLessThan(out.indexOf("second"));
    expect(out).toContain("### A/B");
    expect(out).toContain("child");
    expect(out).toContain("# Doc");
  });

  it("is deterministic: the same input renders byte-identically", () => {
    const context = buildExportContext(sampleAnnotations(), PREFIX, {
      selectedPaths: [["Methods"], ["Results"]],
      includeUngrouped: true,
    });
    const once = renderTemplate(MARKDOWN_PRESET.template, context);
    const twice = renderTemplate(MARKDOWN_PRESET.template, context);
    expect(once).toBe(twice);
  });
});

describe("shipped presets carry annotation comments", () => {
  const withComments = [
    annotation("g1", ["grp/A"], { comment: "grouped note" }),
    annotation("u1", [], { comment: "ungrouped note" }),
  ];

  const render = (preset: typeof MARKDOWN_PRESET): string =>
    renderTemplate(
      preset.template,
      buildExportContext(withComments, PREFIX, {
        selectedPaths: [["A"]],
        includeUngrouped: true,
      }),
      { escape: preset.escape },
    );

  it("emits comments for grouped AND ungrouped annotations (markdown)", () => {
    const out = render(MARKDOWN_PRESET);
    // "  - grouped" / ">grouped": "grouped note" alone is a substring of "ungrouped note".
    expect(out).toMatch(/[\s>]grouped note/);
    expect(out).toContain("ungrouped note");
  });

  it("emits comments for grouped AND ungrouped annotations (html)", () => {
    const out = render(HTML_PRESET);
    // "  - grouped" / ">grouped": "grouped note" alone is a substring of "ungrouped note".
    expect(out).toMatch(/[\s>]grouped note/);
    expect(out).toContain("ungrouped note");
  });
});
