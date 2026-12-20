import hljs from "highlight.js/lib/common";
import type { Emitter } from "highlight.js";
import type { Row, Snapshot } from "./model.js";

export type Token = [start: number, end: number, scope: string];
const MAX_LINE_TOKENS = 512;
const MAX_SNAPSHOT_TOKENS = 20_000;
// Only send scopes with a corresponding color in reviewStyles.
const styledScopes = new Set([
  "comment", "quote", "keyword", "literal", "tag", "name", "section", "selector-tag",
  "string", "regexp", "attr", "attribute", "symbol", "number", "variable", "built_in",
  "type", "title", "selector-id", "selector-class", "meta",
]);
const aliases = new Map(Object.entries({
  mjs: "javascript", cjs: "javascript", jsx: "javascript", mts: "typescript", cts: "typescript", tsx: "typescript",
  vue: "xml", svelte: "xml", h: "c", hpp: "cpp", cs: "csharp", sh: "bash", zsh: "bash", jsonc: "json",
}));

// Collect raw text and innermost scope instead of generating and parsing HTML.
// Highlight.js 11 calls openNode/closeNode for modes and startScope/endScope for keywords.
class TokenEmitter implements Emitter {
  private scopes: string[] = [];
  readonly parts: [text: string, scope: string][] = [];
  openNode(scope: string) { this.scopes.push(scope.split(".", 1)[0] ?? ""); }
  closeNode() { this.scopes.pop(); }
  startScope(scope: string) { this.openNode(scope); }
  endScope() { this.closeNode(); }
  addText(text: string) { if (text !== "") this.parts.push([text, this.scopes.at(-1) ?? ""]); }
  __addSublanguage(emitter: Emitter) {
    if (emitter instanceof TokenEmitter) for (const part of emitter.parts) this.parts.push(part);
  }
  finalize() { this.scopes.length = 0; }
  toHTML() { return ""; }
}
hljs.configure({ __emitter: TokenEmitter });

// Tokenize across lines for multiline scopes, but only allocate ranges until the budget runs out.
function* tokenize(text: string, language: string): Generator<Token[]> {
  const { _emitter, errorRaised } = hljs.highlight(text, { language, ignoreIllegals: true });
  if (errorRaised !== undefined || !(_emitter instanceof TokenEmitter)) return;
  let offset = 0;
  for (const [chunk] of _emitter.parts) {
    if (!text.startsWith(chunk, offset)) return;
    offset += chunk.length;
  }
  if (offset !== text.length) return;
  let line: Token[] = [];
  let column = 0;
  for (const [chunk, scope] of _emitter.parts) {
    for (const [index, part] of chunk.split("\n").entries()) {
      if (index > 0) { yield line; line = []; column = 0; }
      // A single extra token marks an over-limit line for omission.
      if (part !== "" && styledScopes.has(scope) && line.length <= MAX_LINE_TOKENS) line.push([column, column + part.length, scope]);
      column += part.length;
    }
  }
  yield line;
}

export function highlightSnapshot(view: Snapshot): Map<number, Token[]> {
  const result = new Map<number, Token[]>();
  const extension = view.path.split(/[/.]/u).pop()?.toLowerCase() ?? "";
  const language = aliases.get(extension) ?? extension;
  if (!hljs.getLanguage(language)) return result;
  const git = view.source !== "files";
  interface HunkLine { index: number; row: Row }
  let remaining = MAX_SNAPSHOT_TOKENS;
  const paint = (rows: HunkLine[], deleted: boolean) => {
    if (remaining === 0) return;
    const text = rows.map(({ row }) => git ? row.text.slice(1) : row.text).join("\n");
    let i = 0;
    for (const line of tokenize(text, language)) {
      const entry = rows[i++];
      if (entry === undefined || (deleted && entry.row.kind !== "remove")) continue;
      // Keep whole lines plain rather than sending partial colors or an oversized worker message.
      if (line.length === 0 || line.length > MAX_LINE_TOKENS || line.length > remaining) continue;
      result.set(entry.index, line);
      remaining -= line.length;
      if (remaining === 0) break;
    }
  };
  // Context participates in both versions, but is displayed from the new side.
  const oldRows: HunkLine[] = [], newRows: HunkLine[] = [];
  const flush = () => {
    if (oldRows.some(({ row }) => row.kind === "remove")) paint(oldRows, true);
    if (newRows.length > 0) paint(newRows, false);
    oldRows.length = newRows.length = 0;
  };
  for (const [index, row] of view.rows.entries()) {
    if (row.kind === "meta") {
      if (row.text.startsWith("@@")) flush();
      continue;
    }
    const line = { index, row };
    if (git && row.kind !== "add") oldRows.push(line);
    if (row.kind !== "remove") newRows.push(line);
  }
  flush();
  return result;
}
