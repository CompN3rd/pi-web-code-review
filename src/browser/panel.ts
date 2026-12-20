import { LitElement, html, type PropertyValues } from "lit";
import { sourceView, type SourceView } from "./sourceView.js";
import { reviewStyles } from "./styles.js";
import { readPreferences, writePreferences, type ReviewLayout, type ReviewPreferences } from "./preferences.js";
import { createReviewText, type ReviewText } from "./localization.js";
import type { FileTreeEntry, MarkdownRenderingCapability, WorkspacePanelContext } from "@jmfederico/pi-web/plugin-api";
import { isGitSource, isWorkspacePath, MAX_FILES, MAX_TEXT_LENGTH, parseComparison, parseDiff, parsePaths, type GitComparison, type ReviewSource } from "../protocol.js";
import { anchorInSnapshot, anchorLabel, randomId, ReviewStore, reviewMarkdown, snapshot, sourceLabel, workspaceKey, type Anchor, type Comment, type Row } from "./model.js";
import type { ReviewChips } from "./chips.js";

interface Editor extends Anchor { body: string; hash: string; id?: string; createdAt?: number }
interface ScrollPosition { top: number; left: number }
interface VisibleLine { button: HTMLButtonElement; offset: number }
const MIN_DIFF_HEIGHT = 96;
export type FeedbackErrorKind = "acceptance" | "action" | "read";

function selectionKey(context: WorkspacePanelContext): string {
  const session = context.state?.selectedSession;
  return JSON.stringify([workspaceKey(context), context.workspace.path, context.state?.selectedMachine?.id,
    session?.id, session?.cwd, session?.pending, session?.archived]);
}

function verticalScrollParent(element: Element): Element {
  const parent = (child: Element) => {
    const root = child.getRootNode();
    return child.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  };
  for (let ancestor = parent(element); ancestor !== null; ancestor = parent(ancestor)) {
    const overflow = element.ownerDocument.defaultView?.getComputedStyle(ancestor).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return ancestor;
  }
  return element.ownerDocument.scrollingElement ?? element.ownerDocument.documentElement;
}

export class ReviewPanel extends LitElement {
  static override properties = { context: { attribute: false }, revision: { type: Number } };
  declare context: WorkspacePanelContext;
  declare revision: number;
  chips: ReviewChips | undefined;
  store: ReviewStore | undefined;
  lifetime: AbortSignal | undefined;
  text: ReviewText = createReviewText();
  markdown: MarkdownRenderingCapability | undefined;
  private renderMarkdown(text: string) {
    return this.markdown?.render({ machineId: this.context.machine.id, text, allowManualPreview: true }) ?? text;
  }
  private preferences = readPreferences();
  private settingsLayout: ReviewLayout = this.preferences.layout;
  private dialogKind: "settings" | "files" | "notes" | undefined;
  private preferenceError = "";
  private source: ReviewSource = "files";
  private diffContext: number | "all" = 3;
  private scrollPositions = new Map<Element, ScrollPosition>();
  private outerPosition: ScrollPosition | undefined;
  private visibleLine: VisibleLine | undefined;
  private restoringScroll = false;
  private outerScroller: Element | undefined;
  private layoutObserver: ResizeObserver | undefined;
  private resetFileScroll = false;
  private rememberScroll = (event: Event): void => {
    const target = event.target === this.ownerDocument ? this.ownerDocument.scrollingElement : event.target;
    if (!this.isConnected || this.restoringScroll || !(target instanceof Element)) return;
    const position = { top: target.scrollTop, left: target.scrollLeft };
    if (target === this.outerScroller) this.outerPosition = position;
    else if (this.renderRoot.contains(target)) this.scrollPositions.set(target, position);
    if (target === this.diffScroller()) this.visibleLine = this.firstVisibleLine(target);
  };
  private baseRef = "main";
  private headRef = "HEAD";
  private comparisonMode: GitComparison["mode"] = "merge-base";
  private comparison: GitComparison | undefined;
  private comparing: AbortController | undefined;
  private directory = "";
  private entries: FileTreeEntry[] = [];
  private view: SourceView | undefined;
  private highlighting: AbortController | undefined;
  private editor: Editor | undefined;
  private comments: Comment[] = [];
  private error = "";
  // Accepted-but-not-cleared feedback must survive later action and read failures.
  private feedbackErrors: Record<FeedbackErrorKind, string> = { acceptance: "", action: "", read: "" };
  onFeedbackError: ((message: string, kind: FeedbackErrorKind) => void) | undefined;
  private selection = "";
  private selectionRevision = 0;
  private feedbackRead = 0;
  private connection = 0;
  private saving = false;
  private focusEditor = false;
  private notice = "";
  private listLoading = false;
  private viewLoading = false;
  private listing: AbortController | undefined;
  private reading: AbortController | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.connection++;
    void this.loadComments();
    this.renderRoot.addEventListener("scroll", this.rememberScroll, true);
    // Host workspace slots can live in another shadow root; their scroll events do not reach the document.
    this.outerScroller = verticalScrollParent(this);
    this.outerScroller.addEventListener("scroll", this.rememberScroll);
    this.ownerDocument.addEventListener("scroll", this.rememberScroll);
    const Resize = this.ownerDocument.defaultView?.ResizeObserver;
    if (Resize !== undefined) {
      this.layoutObserver = new Resize(this.fitReview);
      this.layoutObserver.observe(this.outerScroller);
      this.layoutObserver.observe(this);
    }
    // Reattaching the same panel is navigation, not a request to reset a comparison.
    if (this.view === undefined) void this.refresh();
    else {
      // An invalidation can start a fresh read while detached. Keep it owned
      // by openFile so it can finish here or be cancelled by navigation.
      if (this.reading?.signal.aborted === true) this.viewLoading = false;
      this.setView(this.view);
      void this.loadList();
    }
    const positions = new Map(this.scrollPositions);
    const outerPosition = this.outerPosition;
    const anchor = this.visibleLine;
    const wasHostScroll = this.hasAttribute("data-host-scroll");
    const connection = this.connection;
    this.restoringScroll = true;
    void this.updateComplete.then(() => {
      const restore = () => {
        if (!this.isConnected || this.connection !== connection) return;
        for (const [element, position] of positions) {
          element.scrollTop = position.top; element.scrollLeft = position.left;
        }
        if (outerPosition !== undefined && this.outerScroller !== undefined) {
          this.outerScroller.scrollTop = outerPosition.top; this.outerScroller.scrollLeft = outerPosition.left;
        }
        if (this.hasAttribute("data-host-scroll") !== wasHostScroll) {
          const oldHorizontal = this.horizontalScroller(wasHostScroll);
          const horizontal = this.horizontalScroller(!wasHostScroll);
          if (horizontal !== null && oldHorizontal !== null) horizontal.scrollLeft = positions.get(oldHorizontal)?.left ?? 0;
          this.alignLine(anchor);
        }
      };
      restore();
      // Host layout and document scroll ranges settle after the panel is inserted.
      const window = this.ownerDocument.defaultView;
      if (window === null) { this.restoringScroll = false; return; }
      window.requestAnimationFrame(() => {
        restore();
        window.requestAnimationFrame(() => { if (this.connection === connection) this.restoringScroll = false; });
      });
    });
  }
  override disconnectedCallback(): void {
    this.connection++; this.feedbackRead++;
    this.renderRoot.removeEventListener("scroll", this.rememberScroll, true);
    this.outerScroller?.removeEventListener("scroll", this.rememberScroll);
    this.outerScroller = undefined;
    this.ownerDocument.removeEventListener("scroll", this.rememberScroll);
    this.layoutObserver?.disconnect();
    this.layoutObserver = undefined;
    this.closeDialog();
    this.listing?.abort(); this.reading?.abort(); this.comparing?.abort(); this.highlighting?.abort();
    super.disconnectedCallback();
  }
  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("revision") && changed.get("revision") !== undefined) void this.refresh();
    for (const chrome of this.renderRoot.querySelectorAll(".review-chrome, .viewer-chrome")) this.layoutObserver?.observe(chrome);
    this.fitReview();
    if (this.resetFileScroll) {
      this.resetFileScroll = false;
      if (this.view !== undefined) this.startOfFile();
    }
    if (this.focusEditor) {
      const textarea = this.renderRoot.querySelector<HTMLTextAreaElement>(".editor textarea");
      const editor = textarea?.closest(".editor");
      if (textarea != null && editor != null) {
        this.focusEditor = false;
        textarea.focus({ preventScroll: true });
        const scroller = this.diffScroller();
        const bounds = scroller === undefined ? undefined : this.scrollBounds(scroller);
        const fits = bounds === undefined || editor.getBoundingClientRect().height <= bounds.bottom - bounds.top;
        (fits ? editor : textarea).scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }
  private diffScroller(): Element | undefined {
    return this.hasAttribute("data-host-scroll") ? this.outerScroller : this.renderRoot.querySelector(".viewer-content") ?? undefined;
  }
  private horizontalScroller(hostScroll: boolean): Element | null {
    return this.renderRoot.querySelector(hostScroll ? ".code" : ".viewer-content");
  }
  private scrollBounds(scroller: Element) {
    const viewport = this.ownerDocument.defaultView?.innerHeight ?? 0;
    if (scroller === this.ownerDocument.scrollingElement) return { top: 0, bottom: viewport };
    const rect = scroller.getBoundingClientRect();
    return { top: Math.max(0, rect.top + scroller.clientTop), bottom: Math.min(viewport, rect.top + scroller.clientTop + scroller.clientHeight) };
  }
  private firstVisibleLine(scroller: Element): VisibleLine | undefined {
    const { top, bottom } = this.scrollBounds(scroller);
    if (bottom <= top) return undefined;
    const lines = this.renderRoot.querySelectorAll<HTMLButtonElement>(".code button.line");
    // Rows are in document order; avoid measuring every row during a native scroll event.
    let low = 0, high = lines.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (lines.item(middle).getBoundingClientRect().bottom > top) high = middle; else low = middle + 1;
    }
    const button = lines[low];
    if (button === undefined) return undefined;
    const y = button.getBoundingClientRect().top;
    return y < bottom ? { button, offset: y - top } : undefined;
  }
  private alignLine(line: VisibleLine | undefined): void {
    const scroller = this.diffScroller();
    if (line?.button.isConnected !== true || scroller === undefined) return;
    scroller.scrollTop += line.button.getBoundingClientRect().top - this.scrollBounds(scroller).top - line.offset;
  }
  private fitReview = (): void => {
    const outer = this.outerScroller;
    const chrome = this.renderRoot.querySelector<HTMLElement>(".review-chrome");
    const viewerChrome = this.renderRoot.querySelector<HTMLElement>(".viewer-chrome");
    const workspace = this.renderRoot.querySelector(".review-workspace");
    if (this.clientWidth === 0 || outer === undefined || chrome === null || viewerChrome === null || workspace === null) return;
    // Estimate the worst-case space left for the diff in the bounded layout, independent of its content height.
    const style = this.ownerDocument.defaultView?.getComputedStyle(workspace);
    const narrow = style?.getPropertyValue("--narrow-review").trim() === "1";
    const notesFraction = (parseFloat(style?.getPropertyValue("--stacked-notes-height") ?? "") || 0) / 100;
    const viewerHeight = (outer.clientHeight - chrome.offsetHeight) * (1 - notesFraction);
    const hostScroll = narrow || outer === this.ownerDocument.scrollingElement || viewerHeight - viewerChrome.offsetHeight < MIN_DIFF_HEIGHT;
    const wasHostScroll = this.hasAttribute("data-host-scroll");
    if (hostScroll === wasHostScroll) return;
    const scroller = this.diffScroller();
    const line = this.visibleLine ?? (scroller === undefined ? undefined : this.firstVisibleLine(scroller));
    const left = this.horizontalScroller(wasHostScroll)?.scrollLeft ?? 0;
    this.toggleAttribute("data-host-scroll", hostScroll);
    const horizontal = this.horizontalScroller(hostScroll);
    if (horizontal !== null) horizontal.scrollLeft = left;
    this.alignLine(line);
    const newScroller = this.diffScroller();
    if (newScroller !== undefined) this.visibleLine = this.firstVisibleLine(newScroller);
  };
  private startOfFile(): void {
    for (const hostScroll of [false, true]) {
      const horizontal = this.horizontalScroller(hostScroll);
      if (horizontal !== null) horizontal.scrollLeft = 0;
    }
    const scroller = this.diffScroller();
    if (scroller === undefined) return;
    if (scroller !== this.outerScroller) { scroller.scrollTop = 0; return; }
    const heading = this.renderRoot.querySelector(".file-heading");
    if (heading === null) return;
    const bounds = this.scrollBounds(scroller);
    const rect = heading.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) scroller.scrollTop += rect.top - bounds.top;
  }
  updateContext(context: WorkspacePanelContext): void {
    const selection = selectionKey(context);
    if (selection !== this.selection) { this.selection = selection; this.selectionRevision++; }
    this.context = context;
  }
  refreshFeedback(message?: string): void {
    void this.loadComments();
    if (message !== undefined) this.notice = message;
    this.requestUpdate();
  }
  private requireChips(): ReviewChips {
    if (this.chips === undefined) throw new Error("Composer integration is unavailable");
    return this.chips;
  }
  private fail(error: unknown): void { this.error = error instanceof Error ? error.message : String(error); this.requestUpdate(); }
  // Activation-owned updates only display state; reporting is a separate path to avoid recursion.
  setFeedbackError(message: string, kind: FeedbackErrorKind = "action"): void {
    this.feedbackErrors[kind] = message; this.requestUpdate();
  }
  private reportFeedbackError(message: string, kind: FeedbackErrorKind): void {
    this.setFeedbackError(message, kind); this.onFeedbackError?.(message, kind);
  }
  private feedbackFailed(error: unknown, kind: FeedbackErrorKind = "action"): void {
    this.reportFeedbackError(error instanceof Error ? error.message : String(error), kind);
  }
  private async loadComments(): Promise<void> {
    const read = ++this.feedbackRead;
    const key = workspaceKey(this.context);
    try {
      const comments = await this.requireStore().load(key);
      if (read !== this.feedbackRead || !this.isConnected || this.lifetime?.aborted === true || key !== workspaceKey(this.context)) return;
      this.comments = comments; this.requestUpdate();
    } catch (error) {
      if (read === this.feedbackRead && this.lifetime?.aborted !== true) this.feedbackFailed(error, "read");
    }
  }
  private requireStore(): ReviewStore {
    if (this.store === undefined) throw new Error("Review storage is unavailable");
    return this.store;
  }
  private signal(controller: AbortController): AbortSignal {
    return this.lifetime === undefined ? controller.signal : AbortSignal.any([controller.signal, this.lifetime]);
  }
  private setView(view: SourceView | undefined): void {
    // Identical refreshes can keep both an in-flight worker and its viewport observer.
    const reuse = view !== undefined && view.code === this.view?.code && this.highlighting?.signal.aborted === false;
    this.view = view;
    if (reuse) return;
    this.highlighting?.abort();
    if (view === undefined || !this.isConnected) return;
    this.highlighting = new AbortController();
    view.highlight(this.signal(this.highlighting));
  }
  private async applyComparison(): Promise<void> {
    const previous = this.view;
    this.comparing?.abort(); this.listing?.abort(); this.reading?.abort();
    const controller = new AbortController(); this.comparing = controller;
    const signal = this.signal(controller);
    this.comparison = undefined; this.setView(undefined); this.entries = [];
    this.listLoading = false; this.viewLoading = false; this.error = ""; this.requestUpdate();
    try {
      const peer = this.context.peer;
      if (peer?.request === undefined) throw new Error("Git review backend unavailable");
      const comparison = parseComparison(await peer.request("compare", {
        source: "git-compare", baseRef: this.baseRef.trim(), headRef: this.headRef.trim(), mode: this.comparisonMode,
      }, { signal }));
      if (signal.aborted) return;
      this.comparison = comparison;
      await this.loadList();
      signal.throwIfAborted();
      if (previous !== undefined) await this.openFile(previous.path, previous);
    } catch (error) { if (!signal.aborted) this.fail(error); }
    finally { if (this.comparing === controller) { this.comparing = undefined; this.requestUpdate(); } }
  }
  private async refresh(): Promise<void> {
    if (this.source === "git-compare") { await this.applyComparison(); return; }
    const path = this.view?.path;
    await Promise.all([this.loadList(), path === undefined ? Promise.resolve() : this.openFile(path)]);
  }
  private async loadList(): Promise<void> {
    this.listing?.abort();
    if (this.source === "git-compare" && this.comparison === undefined) return;
    const controller = new AbortController(); this.listing = controller;
    const signal = this.signal(controller);
    this.listLoading = true; this.error = ""; this.requestUpdate();
    try {
      let entries: FileTreeEntry[];
      if (this.source === "files") {
        // Hosts before 1.202611.7 ignore metadata; Review only needs name, path and type.
        const options = { signal, metadata: "none" } as const;
        const result = this.context.files.capabilityVersion === 1
          ? await this.context.files.listFiles(this.directory, options) : await this.context.files.listFiles(this.directory);
        if (result.truncated || result.entries.length > MAX_FILES) throw new Error("Directory is too large; enter a narrower directory");
        entries = result.entries.filter((entry) => isWorkspacePath(entry.path));
      } else {
        const peer = this.context.peer;
        if (peer?.request === undefined) throw new Error("Git review backend is unavailable. Enable the plugin on this machine and restart its session daemon");
        const paths = parsePaths(await peer.request("changes", { source: this.source, ...(this.comparison === undefined ? {} : { comparison: { ...this.comparison } }) }, { signal }));
        entries = paths.map((path) => ({ path, name: path, type: "file" }));
      }
      if (signal.aborted) return;
      this.entries = entries;
    } catch (error) { if (!signal.aborted) this.fail(error); }
    finally { if (this.listing === controller) { this.listLoading = false; this.requestUpdate(); } }
  }
  private async openFile(path: string, previous = this.view): Promise<void> {
    this.reading?.abort();
    const controller = new AbortController(); this.reading = controller;
    const signal = this.signal(controller);
    const source = this.source; const comparison = this.comparison;
    this.viewLoading = true; this.error = ""; this.requestUpdate();
    try {
      if (!isWorkspacePath(path)) throw new Error("Enter a workspace-relative file path");
      let text: string;
      let canonical: string | undefined;
      if (source === "files") {
        const result = this.context.files.capabilityVersion === 1
          ? await this.context.files.readFile(path, { signal }) : await this.context.files.readFile(path);
        if (result.binary || result.truncated || result.content.length > MAX_TEXT_LENGTH) throw new Error("Binary, truncated, or oversized files cannot be reviewed inline");
        text = result.content;
      } else {
        const peer = this.context.peer;
        if (peer?.request === undefined) throw new Error("Git review backend unavailable");
        const input = { source, path, ...(comparison === undefined ? {} : { comparison: { ...comparison } }) };
        text = parseDiff(await peer.request("diff", { ...input, context: this.diffContext }, { signal }));
        // Keep existing saved-comment fingerprints independent of display context.
        if (this.diffContext !== 3) canonical = parseDiff(await peer.request("diff", { ...input, context: 3 }, { signal }));
      }
      const next = snapshot(path, source, text, comparison);
      if (canonical !== undefined) next.hash = snapshot(path, source, canonical, comparison).hash;
      if (signal.aborted) return;
      if (this.view?.path !== path) {
        this.scrollPositions.clear();
        this.outerPosition = undefined; this.visibleLine = undefined;
        this.resetFileScroll = true;
      }
      this.setView(sourceView(next, previous));
      if (this.editor !== undefined) this.focusEditor = true;
      // Never attach an unfinished comment to refreshed or unrelated content.
      if (this.editor !== undefined && (this.editor.path !== path || this.editor.source !== source || this.editor.hash !== next.hash)) {
        this.notice = "The source changed. Your unfinished comment remains in the draft editor, but cannot be saved against this snapshot. Copy its text before cancelling.";
      }
    } catch (error) { if (!signal.aborted) { this.setView(undefined); this.fail(error); } }
    finally { if (this.reading === controller) { this.viewLoading = false; this.requestUpdate(); } }
  }
  private async changeDiffContext(value: string): Promise<void> {
    const previous = this.view;
    const code = this.renderRoot.querySelector<HTMLElement>(".code");
    const scroller = this.diffScroller();
    const line = scroller === undefined ? undefined : this.firstVisibleLine(scroller);
    const label = line?.button.getAttribute("aria-label");
    this.diffContext = value === "all" ? "all" : Number(value);
    if (this.view !== undefined) await this.openFile(this.view.path);
    this.requestUpdate(); await this.updateComplete;
    if (!this.isConnected || line === undefined || label == null || code === null || !code.isConnected
      || this.view?.path !== previous?.path || this.view?.source !== previous?.source) return;
    const next = [...code.querySelectorAll<HTMLButtonElement>("button.line")].find((button) => button.getAttribute("aria-label") === label);
    if (next !== undefined) this.alignLine({ button: next, offset: line.offset });
  }
  private selectSource(value: string): void {
    if (value !== "files" && !isGitSource(value)) return;
    this.comparing?.abort(); this.comparing = undefined;
    this.listing?.abort(); this.listLoading = false;
    this.source = value; this.comparison = undefined; this.setView(undefined); this.entries = [];
    this.reading?.abort(); this.reading = undefined; this.viewLoading = false;
    if (value === "git-compare") void this.applyComparison(); else void this.loadList();
  }
  private selectLine(row: Row, extend: boolean): void {
    const view = this.view;
    if (this.saving || view === undefined || this.viewLoading || row.line === undefined || row.side === undefined) return;
    if (extend && this.editor !== undefined && this.editor.id === undefined && this.editor.path === view.path && this.editor.source === view.source && this.editor.side === row.side && this.editor.hash === view.hash) {
      this.editor = { ...this.editor, start: Math.min(this.editor.start, row.line), end: Math.max(this.editor.start, row.line) };
    } else if (this.editor === undefined) {
      this.editor = { path: view.path, source: view.source, side: row.side, start: row.line, end: row.line, hash: view.hash, body: "", ...(view.comparison === undefined ? {} : { comparison: view.comparison }) };
    } else {
      this.notice = "Save or cancel the current comment first. Shift-click extends a range on the same side.";
    }
    this.focusEditor = true;
    this.requestUpdate();
  }
  private async saveEditor(): Promise<void> {
    const editor = this.editor;
    if (this.saving || editor === undefined || editor.body.trim() === "" || this.viewLoading || editor.hash !== this.view?.hash || !anchorInSnapshot(editor, this.view)) return;
    const context = this.context; const key = workspaceKey(context); const connection = this.connection;
    this.saving = true; this.feedbackRead++; this.requestUpdate();
    try {
      const comment: Comment = { ...editor, id: editor.id ?? randomId(), createdAt: editor.createdAt ?? Date.now() };
      const store = this.requireStore();
      this.requireChips().withdrawWorkspace(key);
      await (editor.id === undefined ? store.add(key, comment) : store.update(key, comment));
      if (this.editor === editor) this.editor = undefined;
      if (connection !== this.connection || !this.isConnected || this.lifetime?.aborted === true) return;
      this.notice = "Comment saved. Attach the updated review when ready.";
      await this.loadComments(); context.host.requestRender();
    } catch (error) { if (this.lifetime?.aborted !== true) this.feedbackFailed(error); }
    finally { this.saving = false; this.requestUpdate(); }
  }
  private async removeComment(comment: Comment): Promise<void> {
    if (this.saving) return;
    const context = this.context; const key = workspaceKey(context); const connection = this.connection;
    this.saving = true; this.feedbackRead++; this.requestUpdate();
    try {
      this.requireChips().withdrawWorkspace(key);
      await this.requireStore().remove(key, comment.id);
      if (this.editor?.id === comment.id) this.editor = undefined;
      if (connection !== this.connection || !this.isConnected || this.lifetime?.aborted === true) return;
      this.notice = "Comment removed. Attach any remaining feedback again before sending.";
      await this.loadComments(); context.host.requestRender();
    } catch (error) { if (this.lifetime?.aborted !== true) this.feedbackFailed(error); }
    finally { this.saving = false; this.requestUpdate(); }
  }
  private editComment(comment: Comment): void {
    if (this.saving) return;
    if (this.editor !== undefined) { this.notice = "Save or cancel the current comment first."; this.requestUpdate(); return; }
    this.editor = { ...comment };
    this.focusEditor = true;
    this.comparing?.abort(); this.comparing = undefined;
    this.source = comment.source; this.comparison = comment.comparison;
    this.setView(undefined); this.entries = [];
    if (comment.comparison !== undefined) {
      this.baseRef = comment.comparison.baseRef; this.headRef = comment.comparison.headRef; this.comparisonMode = comment.comparison.mode;
    }
    void this.loadList(); void this.openFile(comment.path);
  }
  private async attachReview(): Promise<void> {
    if (this.saving) return;
    const context = this.context; const connection = this.connection;
    const selection = selectionKey(context); const revision = this.selectionRevision;
    const isCurrent = () => this.isConnected && this.connection === connection
      && this.selectionRevision === revision && selectionKey(this.context) === selection
      && !this.saving && this.lifetime?.aborted !== true;
    try {
      // Keep the captured prompt facade, but allow fresh host contexts for the same selection.
      await this.requireChips().attach(context, isCurrent);
    } catch (error) {
      if (isCurrent()) this.feedbackFailed(error);
    }
  }
  private changeEditor(field: "body" | "start" | "end", event: Event): void {
    if (this.saving || this.editor === undefined || !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) return;
    this.editor = { ...this.editor, [field]: field === "body" ? event.target.value : Number(event.target.value) };
    this.requestUpdate();
  }
  private openDialog(kind: "settings" | "files" | "notes"): void {
    this.dialogKind = kind;
    this.settingsLayout = this.preferences.layout;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      if (!this.isConnected || this.dialogKind !== kind) return;
      const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog");
      if (dialog !== null && !dialog.open) dialog.showModal();
    });
  }
  private closeDialog(): void {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close();
    this.dialogKind = undefined;
    this.requestUpdate();
  }
  private setPreferences(value: ReviewPreferences): void {
    this.preferences = value;
    try { writePreferences(value); this.preferenceError = ""; }
    catch { this.preferenceError = "Review settings could not be saved in this browser. Your choice applies for this panel only."; }
    this.requestUpdate();
  }
  private stepFile(direction: number): void {
    const files = this.entries.filter((entry) => entry.type === "file");
    const index = files.findIndex((entry) => entry.path === this.view?.path);
    const entry = files[index + direction];
    if (entry !== undefined) void this.openFile(entry.path);
  }
  private renderEditor() {
    const editor = this.editor;
    if (editor === undefined) return null;
    const valid = !this.viewLoading && editor.hash === this.view?.hash && anchorInSnapshot(editor, this.view);
    const t = this.text.t;
    return html`<section class="editor" dir=${this.text.direction} aria-label=${t("editor")}>
      <strong>${anchorLabel(editor)} · ${t(editor.id === undefined ? "draft" : "edit")}</strong>
      ${valid ? null : html`<p role="alert">${t("invalidRange")}</p>`}
      <label>${t("comment")}<textarea dir="auto" ?disabled=${this.saving} rows="4" .value=${editor.body} @input=${(event: Event) => { this.changeEditor("body", event); }} @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); void this.saveEditor(); }
      }}></textarea></label>
      <details class="range"><summary>${t("range")} · ${this.text.number(editor.start)}–${this.text.number(editor.end)}</summary>
        <div class="toolbar"><label>${t("start")} <input ?disabled=${this.saving} type="number" min="1" step="1" .value=${String(editor.start)} @input=${(event: Event) => { this.changeEditor("start", event); }}></label>
        <label>${t("end")} <input ?disabled=${this.saving} type="number" min="1" step="1" .value=${String(editor.end)} @input=${(event: Event) => { this.changeEditor("end", event); }}></label></div>
      </details>
      <div class="toolbar"><button class="ui-button primary" ?disabled=${this.saving || !valid || editor.body.trim() === ""} @click=${() => { void this.saveEditor(); }}>${t("save")}</button>
      <button class="ui-button" ?disabled=${this.saving} @click=${() => { this.editor = undefined; this.notice = ""; this.requestUpdate(); }}>${t("cancel")}</button><span class="hint">${t("shortcut")}</span></div>
    </section>`;
  }
  private renderFiles() {
    const t = this.text.t;
    return html`<details class="file-list ui-file-list" open><summary>${this.source === "files" ? this.directory || t("workspaceFiles") : `${sourceLabel(this.source, this.comparison)} files`}</summary>
      ${this.source === "files" && this.directory !== "" ? html`<button class="ui-button" @click=${() => { this.directory = this.directory.split("/").slice(0, -1).join("/"); void this.loadList(); }}>${t("parent")}</button>` : null}
      ${this.entries.map((entry) => html`<button class="ui-button ui-file-row" title=${entry.path} aria-current=${entry.path === this.view?.path ? "page" : "false"} ?disabled=${this.listLoading} @click=${() => {
        if (entry.type === "directory") { this.directory = entry.path; void this.loadList(); }
        else { this.closeDialog(); void this.openFile(entry.path); }
      }}><span class="file-label ui-file-label">${entry.type === "directory" ? "📁 " : ""}${entry.name}</span></button>`)}
      ${!this.listLoading && this.comparing === undefined && this.entries.length === 0 ? html`<p class="hint">${t("noFiles")}</p>` : null}
    </details>`;
  }
  private renderSaved() {
    const t = this.text.t;
    return html`<p class="hint">${t("local")}</p>
      ${this.editor === undefined ? null : html`<p class="hint draft-count">${t("unsaved")} · ${anchorLabel(this.editor)}</p>`}
      ${this.comments.length === 0 ? html`<p class="hint">${t("noComments")}</p>` : null}
      ${this.comments.map((comment) => html`<article><strong>${anchorLabel(comment)}</strong>
        ${comment.path === this.view?.path && comment.source === this.view.source && comment.hash !== this.view.hash ? html`<p class="stale">${t("stale")}</p>` : null}
        <div class="markdown">${this.renderMarkdown(comment.body)}</div>
        <div class="toolbar"><button class="ui-button" ?disabled=${this.saving} @click=${() => { this.closeDialog(); this.editComment(comment); }}>${t("editComment")}</button><button class="ui-button" ?disabled=${this.saving} @click=${() => { void this.removeComment(comment); }}>${t("removeComment")}</button></div>
      </article>`)}
      <details class="markdown-export"><summary>${t("markdown")}</summary><textarea dir="ltr" aria-label=${t("markdown")} readonly rows="8" .value=${reviewMarkdown(this.comments)}></textarea></details>`;
  }
  private renderDialog() {
    const t = this.text.t;
    return html`<dialog class=${this.dialogKind === "settings" ? "settings" : "sheet"} aria-labelledby="review-dialog-title" @close=${() => { this.dialogKind = undefined; this.requestUpdate(); }}>
      <div class="dialog-heading"><h2 id="review-dialog-title">${t(this.dialogKind === "settings" ? "settings" : this.dialogKind === "files" ? "files" : "notes")}</h2><button class="ui-button" aria-label=${t("close")} @click=${() => { this.closeDialog(); }}>✕</button></div>
      ${this.dialogKind === "settings" ? html`<form @submit=${(event: SubmitEvent) => { event.preventDefault(); this.setPreferences({ ...this.preferences, layout: this.settingsLayout }); this.closeDialog(); }}>
        <p class="hint">${t("layout")}</p>
        <label class="layout-option"><input type="radio" name="layout" value="workbench" .checked=${this.settingsLayout === "workbench"} @change=${() => { this.settingsLayout = "workbench"; this.requestUpdate(); }}><span><strong>${t("workbench")}</strong><span class="hint">${t("workbenchHelp")}</span></span></label>
        <label class="layout-option"><input type="radio" name="layout" value="focus" .checked=${this.settingsLayout === "focus"} @change=${() => { this.settingsLayout = "focus"; this.requestUpdate(); }}><span><strong>${t("focus")}</strong><span class="hint">${t("focusHelp")}</span></span></label>
        <p class="hint">${t("layoutHelp")}</p>
        <button class="ui-button primary settings-save">${t("apply")}</button>
      </form>` : this.dialogKind === "files" ? this.renderFiles() : this.dialogKind === "notes" ? this.renderSaved() : null}
    </dialog>`;
  }
  override render() {
    const t = this.text.t;
    const view = this.view;
    const inlineEditor = this.editor !== undefined && this.editor.hash === view?.hash && anchorInSnapshot(this.editor, view);
    const files = this.entries.filter((entry) => entry.type === "file");
    const fileIndex = files.findIndex((entry) => entry.path === view?.path);
    return html`<section class=${`review-panel ${this.preferences.layout}${this.preferences.wrapCode ? " wrap" : ""}`} aria-label=${t("name")} dir=${this.text.direction}>
      <div class="review-chrome">
      <header class="review-header"><h2>${t("heading")}</h2><div class="review-actions">
        <span>${t("savedCount", { count: this.comments.length })} <span class="draft-count">· ${t(this.editor === undefined ? "noDraft" : "unsaved")}</span></span>
        <button class="ui-button primary attach" title=${t("attachHelp")} ?disabled=${this.saving || this.comments.length === 0} @click=${() => { void this.attachReview(); }}>${t("attach")}</button>
        <button class="ui-button settings-button" @click=${() => { this.openDialog("settings"); }}>${t("settings")}</button>
      </div></header>
      <div class="source-bar ui-toolbar"><div class="source-tabs ui-toolbar-group" role="group" aria-label=${t("sources")}>
        ${([ ["files", "Files"], ["git-unstaged", "Unstaged"], ["git-staged", "Staged"], ["git-compare", "Compare"] ] as const).map(([value, label]) => html`<button class="ui-button" data-source=${value} aria-pressed=${String(this.source === value)} @click=${() => { if (this.source !== value) this.selectSource(value); }}>${t(label)}</button>`)}
      </div><button class="ui-button" @click=${() => { void this.refresh(); }}>${t("refresh")}</button></div>
      <div class="source-controls">
      ${this.source === "files" ? null : html`<label class="toolbar context-control">${t("context")}
        <select class="ui-select" aria-label=${t("context")} .value=${String(this.diffContext)} ?disabled=${this.viewLoading || this.editor !== undefined}
          title=${t("contextHelp")}
          @change=${(event: Event) => {
            if (!(event.target instanceof HTMLSelectElement)) return;
            const value = event.target.value;
            void this.changeDiffContext(value);
          }}>
          <option value="3">${t("lines", { count: 3 })}</option><option value="20">${t("lines", { count: 20 })}</option><option value="100">${t("lines", { count: 100 })}</option><option value="all">${t("wholeFile")}</option>
        </select>
      </label>`}
      ${this.source === "files" ? html`<details><summary>${t("openPath")}</summary><form class="toolbar" @submit=${(event: SubmitEvent) => {
        event.preventDefault(); const form = event.currentTarget;
        if (form instanceof HTMLFormElement) {
          const path = new FormData(form).get("path"); if (typeof path === "string") void this.openFile(path);
        }
      }}><label>${t("path")} <input dir="ltr" name="path" placeholder="src/example.ts"></label><button class="ui-button">${t("openFile")}</button></form></details>` : null}
      ${this.source !== "git-compare" ? null : html`<form class="toolbar" aria-label=${t("compareRevisions")} @submit=${(event: SubmitEvent) => { event.preventDefault(); void this.applyComparison(); }}>
        <label>${t("base")} <input dir="ltr" name="base" required maxlength="256" .value=${this.baseRef} placeholder="main" @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.baseRef = event.target.value; }}></label>
        <label>${t("target")} <input dir="ltr" name="head" required maxlength="256" .value=${this.headRef} placeholder="HEAD" @input=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.headRef = event.target.value; }}></label>
        <label>${t("comparison")} <select class="ui-select" name="mode" .value=${this.comparisonMode} @change=${(event: Event) => {
          if (event.target instanceof HTMLSelectElement && (event.target.value === "merge-base" || event.target.value === "direct")) this.comparisonMode = event.target.value;
        }}><option value="merge-base">${t("mergeBase")}</option><option value="direct">${t("direct")}</option></select></label>
        <button class="ui-button">${t("compare")}</button>
      </form><details class="source-help"><summary>${t("about")}</summary><p class="hint">${t("compareHelp")}</p></details>`}
      </div>
      ${this.error === "" ? null : html`<p class="notice" role="alert">${t(this.error)}</p>`}
      ${this.preferenceError === "" ? null : html`<p class="notice" role="alert">${t(this.preferenceError)}</p>`}
      ${Object.values(this.feedbackErrors).every((message) => message === "") ? null : html`
        ${Object.values(this.feedbackErrors).filter(Boolean).map((message) => html`<p class="notice" role="alert">${t(message)}</p>`)}
        <button class="ui-button" @click=${() => { this.reportFeedbackError("", "acceptance"); this.reportFeedbackError("", "action"); this.reportFeedbackError("", "read"); }}>${t("dismiss")}</button>`}
      <p class="notice" role="status" aria-live="polite">${this.listLoading || this.viewLoading || this.comparing !== undefined ? t("loading") : t(this.notice)}</p>
      </div>
      <div class="review-workspace"><nav class="file-nav" aria-label=${t("files")}>${this.renderFiles()}</nav><main class="viewer">
      <div class="viewer-chrome"><div class="view-tools"><button class="ui-button file-switch" @click=${() => { this.openDialog("files"); }} title=${view?.path ?? t("files")}>${this.preferences.layout === "focus" ? view?.path.split("/").pop() ?? t("choose") : t("filesCount", { count: this.entries.length })} ▾</button>
        <button class="ui-button notes-switch" @click=${() => { this.openDialog("notes"); }}>${t("notesCount", { count: this.comments.length })}</button>
        <button class="ui-button file-step" aria-label=${t("previous")} ?disabled=${this.listLoading || fileIndex <= 0} @click=${() => { this.stepFile(-1); }}>${this.text.direction === "rtl" ? "→" : "←"}</button>
        <button class="ui-button file-step" aria-label=${t("next")} ?disabled=${this.listLoading || fileIndex >= files.length - 1} @click=${() => { this.stepFile(1); }}>${this.text.direction === "rtl" ? "←" : "→"}</button>
        <label class="wrap-control"><input type="checkbox" .checked=${this.preferences.wrapCode} @change=${(event: Event) => { if (event.target instanceof HTMLInputElement) this.setPreferences({ ...this.preferences, wrapCode: event.target.checked }); }}>${t("wrap")}</label>
      </div>
      ${view === undefined ? null : html`<div class="file-heading"><h3 title=${view.path}>${view.path}</h3><span class="hint" title=${t(sourceLabel(view.source, view.comparison))}>${t(sourceLabel(view.source, view.comparison))}</span></div>`}
      </div>
      <div class="viewer-content" dir="ltr">
      ${view === undefined ? html`<div class="empty-state" dir=${this.text.direction}><h3>${t(this.viewLoading ? "opening" : "chooseStart")}</h3><p>${t("chooseHelp")}</p></div>` : html`<div class="code" dir="ltr" aria-label=${t("source")} aria-busy=${String(this.viewLoading)}>${view.rows.map((row, index) => {
          const anchor = row.line === undefined || row.side === undefined ? undefined : { path: view.path, source: view.source, side: row.side, start: row.line, end: row.line };
          const selected = anchor !== undefined && this.editor?.path === view.path && this.editor.source === view.source && this.editor.hash === view.hash
            && this.editor.side === row.side && anchor.start >= this.editor.start && anchor.start <= this.editor.end;
          const comments = anchor === undefined ? [] : this.comments.filter((comment) => comment.path === view.path && comment.source === view.source && comment.hash === view.hash && comment.side === row.side && comment.start === row.line);
          return html`<div class=${`row ${row.kind}${selected ? " selected" : ""}`}>
            ${anchor === undefined ? html`<span class="line"></span>` : html`<button class="line" aria-label=${t(row.side === "old" ? "deletedLine" : "currentLine", { line: row.line ?? 0 })} aria-pressed=${String(selected)} ?disabled=${this.viewLoading} @click=${(event: MouseEvent) => { this.selectLine(row, event.shiftKey); }}>${row.line}</button>`}
            <span class="sign" aria-hidden="true">${row.kind === "add" ? "+" : row.kind === "remove" ? "−" : ""}</span>${view.code[index]}
            ${comments.length === 0 ? null : html`<button class="comment-marker" aria-label=${t("viewComments", { count: comments.length, line: row.line ?? 0 })} @click=${() => { this.openDialog("notes"); }}>${comments.length}</button>`}
          </div>${inlineEditor && this.editor?.side === row.side && this.editor?.start === row.line ? this.renderEditor() : null}${comments.map((comment) => html`<div class="inline-comment">${this.renderMarkdown(comment.body)}<div class="toolbar"><button class="ui-button" ?disabled=${this.saving} @click=${() => { this.editComment(comment); }}>${t("editComment")}</button></div></div>`)}`;
        })}</div>${view.rows.length === 0 ? html`<p class="notice">${t("noLines")}</p>` : null}`}
      ${inlineEditor ? null : this.renderEditor()}
      <div class="hintbar" dir=${this.text.direction}><span class="desktop-hint">${t("desktopHint")}</span><span class="phone-hint">${t("phoneHint")}</span></div>
      </div></main><aside class="saved-review" aria-label=${t("savedReview")}><details ?open=${this.preferences.layout === "workbench"}><summary>${t("savedComments", { count: this.comments.length })}</summary>${this.renderSaved()}</details></aside></div>
      ${this.renderDialog()}
    </section>`;
  }
  static override styles = reviewStyles;
}
