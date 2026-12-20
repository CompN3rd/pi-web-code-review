import { describe, expect, it } from "vitest";
import { highlightSnapshot } from "../src/browser/highlight.js";
import { snapshot } from "../src/browser/model.js";

describe("highlightSnapshot", () => {
  it("keeps old and new multiline state separate, displays new context and resets at hunk boundaries", () => {
    const view = snapshot("example.ts", "git-staged", [
      "@@ -1,3 +1,2 @@", "-/* old", "+// new", " const x = 1;", "-still old",
      "\\ No newline at end of file", "@@ -10 +10 @@", "-const old = 1;", "+const next = 2;",
    ].join("\n"));
    const lines = highlightSnapshot(view);
    expect([...lines.keys()].sort()).toEqual([1, 2, 3, 4, 7, 8]);
    expect(lines.get(3)?.[0]).toEqual([0, 5, "keyword"]);
    expect(lines.get(4)).toEqual([[0, 9, "comment"]]);
    expect(lines.get(7)?.[0]).toEqual([0, 5, "keyword"]);
  });
  it("keeps file offsets for aliases, embedded languages and multiline source", () => {
    const lines = highlightSnapshot(snapshot("widget.vue", "files", '<script>const x = "<img>";\n/* 🌐\n*/</script>'));
    expect(lines.get(0)).toContainEqual([8, 13, "keyword"]);
    expect(lines.get(0)).toContainEqual([18, 25, "string"]);
    expect(lines.get(1)).toEqual([[0, 5, "comment"]]);
    expect(lines.get(2)?.[0]).toEqual([0, 2, "comment"]);
  });
  it("omits unstyled JSON punctuation and bounds the worker response across dense rows", () => {
    const row = `[${"1,".repeat(249)}1]`;
    const json = `[${Array<string>(384).fill(row).join(",\n")}]`;
    const lines = highlightSnapshot(snapshot("dense.json", "files", json));
    expect(lines.get(0)).toHaveLength(250);
    expect(lines.get(0)?.[0]).toEqual([2, 3, "number"]);
    expect([...lines.values()].reduce((total, tokens) => total + tokens.length, 0)).toBeLessThanOrEqual(20_000);
  });
  it("leaves unsupported languages and excessively dense lines plain", () => {
    expect(highlightSnapshot(snapshot("plain.unknown", "files", "const a = 1;")).size).toBe(0);
    const lines = highlightSnapshot(snapshot("large.ts", "files", `${"1,".repeat(3000)}\nconst a = 1;`));
    expect(lines.has(0)).toBe(false);
    expect(lines.get(1)?.[0]).toEqual([0, 5, "keyword"]);
  });
});
