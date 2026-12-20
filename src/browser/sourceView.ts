import type { Token } from "./highlight.js";
import type { Snapshot } from "./model.js";

function paint(code: Element, tokens: Token[]) {
  const source = code.textContent;
  const fragment = document.createDocumentFragment();
  let offset = 0;
  for (const [start, end, scope] of tokens) {
    if (start > offset) fragment.append(source.slice(offset, start));
    const span = document.createElement("span");
    span.className = `hljs-${scope}`;
    span.textContent = source.slice(start, end);
    fragment.append(span);
    offset = end;
  }
  if (offset < source.length) fragment.append(source.slice(offset));
  code.replaceChildren(fragment);
}

function selected(line: Element): boolean {
  // A drag inside a shadow tree can look like a collapsed caret at the host.
  const root: Node & { getSelection?: () => Selection | null } = line.getRootNode();
  const selection = root.getSelection?.() ?? line.ownerDocument.getSelection();
  if (selection === null) return false;
  if (!selection.isCollapsed && selection.containsNode(line, true)) return true;
  if (root instanceof ShadowRoot && typeof selection.getComposedRanges === "function") {
    return selection.getComposedRanges({ shadowRoots: [root] }).some(range => !range.collapsed &&
      (line.contains(range.startContainer) || line.contains(range.endContainer)));
  }
  return false;
}

// The viewport root accounts for both the bounded viewer and host scrolling.
function observeLines(lines: Map<Element, Token[]>, signal: AbortSignal) {
  if (lines.size === 0) return;
  const visible = new Set<Element>();
  let frame: number | undefined;
  function drain() {
    frame = undefined;
    if (signal.aborted) return;
    let budget = 1024;
    for (const target of visible) {
      if ((lines.get(target)?.length ?? 0) > budget) {
        frame = requestAnimationFrame(drain);
        break;
      }
      visible.delete(target);
      observer.unobserve(target);
      const tokens = lines.get(target);
      if (tokens === undefined) continue;
      if (selected(target)) {
        target.ownerDocument.addEventListener("selectionchange", () => { observer.observe(target); }, { once: true, signal });
        continue;
      }
      paint(target, tokens);
      budget -= tokens.length;
      lines.delete(target);
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) visible.add(target); else visible.delete(target);
    }
    if (frame === undefined) drain();
  });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
  }, { once: true });
  for (const line of lines.keys()) observer.observe(line);
}

export interface SourceView extends Snapshot {
  code: HTMLElement[];
  highlight: (signal: AbortSignal) => void;
}

export function sourceView(view: Snapshot, previous?: SourceView): SourceView {
  // Hashes describe canonical diff context, not necessarily the displayed rows.
  if (previous?.path === view.path && previous.source === view.source && previous.rows.length === view.rows.length &&
    previous.rows.every((row, i) => {
      const next = view.rows[i];
      return next?.text === row.text && next.kind === row.kind && next.side === row.side && next.line === row.line;
    })) {
    return { ...view, code: previous.code, highlight: previous.highlight };
  }
  // Lit owns the placement of these nodes, not their children. Coloring one row
  // never rerenders the panel or interferes with inline editors and comments.
  const sameFile = previous?.path === view.path && previous.source === view.source;
  const repaint = new Map<Element, Token[]>();
  const code = view.rows.map((row, i) => {
    const prior = sameFile ? previous.rows[i] : undefined;
    const existing = previous?.code[i];
    if (existing !== undefined && prior?.text === row.text && prior.kind === row.kind) {
      if (existing.childElementCount === 0) return existing;
      // A change elsewhere can alter multiline scopes. Clear obsolete colors
      // after selection ends even if the new grammar emits no tokens here.
      if (selected(existing)) { repaint.set(existing, []); return existing; }
    }
    const line = document.createElement("code");
    line.textContent = (view.source !== "files" && row.kind !== "meta" ? row.text.slice(1) : row.text) || " ";
    return line;
  });
  // On reattachment, only unvisited rows need observing. Restart an interrupted worker.
  let pending: Map<Element, Token[]> | undefined;
  function highlight(signal: AbortSignal) {
    if (signal.aborted || typeof Worker === "undefined" || typeof IntersectionObserver === "undefined") return;
    if (pending !== undefined) { observeLines(pending, signal); return; }
    let worker: Worker;
    try { worker = new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" }); }
    catch { return; } // A host CSP can block workers. Plain source is already available.
    const stop = () => { worker.terminate(); signal.removeEventListener("abort", stop); };
    signal.addEventListener("abort", stop, { once: true });
    worker.onerror = event => { event.preventDefault(); stop(); };
    worker.onmessageerror = stop;
    worker.onmessage = ({ data }: MessageEvent<Map<number, Token[]>>) => {
      stop();
      if (signal.aborted) return;
      pending = repaint;
      for (const [index, tokens] of data) {
        const line = code[index];
        if (line !== undefined) pending.set(line, tokens);
      }
      observeLines(pending, signal);
    };
    try { worker.postMessage(view); } catch { stop(); }
  }
  return { ...view, code, highlight };
}
