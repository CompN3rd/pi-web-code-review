import type { MessageDefinition, PluginLocalization } from "@jmfederico/pi-web/plugin-api";

/** Stable keys in plugin:code-review:review. Keep exported review Markdown in English. */
export const reviewSources = {
  name: "Code Review", heading: "Code review", open: "Open Code Review", workspace: "Workspace", review: "Review",
  settings: "Review settings", files: "Review files", notes: "Review notes", close: "Close dialog",
  editor: "Comment editor", draft: "Unsaved draft", edit: "Unsaved edit", comment: "Comment (Markdown)",
  range: "Line range", start: "Start line", end: "End line", save: "Save comment", cancel: "Cancel edit",
  shortcut: "Ctrl / ⌘ + Enter to save", workspaceFiles: "Workspace files", parent: "Parent directory",
  noFiles: "No files in this view.", local: "Saved locally · not sent. Only saved comments attach. Send from the conversation.",
  unsaved: "1 unsaved draft", noDraft: "No draft", noComments: "No comments yet. Select a line number to add one.",
  stale: "Source changed since this comment was saved. Verify its coordinates before sending.",
  editComment: "Edit comment", removeComment: "Remove comment", markdown: "Feedback Markdown",
  layout: "Layout · saved for this browser", workbench: "Workbench", focus: "Focus",
  workbenchHelp: "Files, code and notes side by side. On phones, files and notes open as sheets.",
  focusHelp: "A wide code view with inline feedback. On phones, review one file at a time.",
  layoutHelp: "Switch layouts without losing your current file, line range or draft. This preference applies across workspaces on this browser.",
  apply: "Apply layout", savedCount: "{count, number} saved", filesCount: "Files ({count, number})", notesCount: "Notes ({count, number})",
  savedComments: "Saved comments ({count, number})", chipLabel: "Review ({count, number})",
  attach: "Attach review to composer", attachHelp: "Attach saved comments as a chip; send from the conversation",
  sources: "Review source selection", filesTab: "Files", unstaged: "Unstaged", staged: "Staged", compare: "Compare", refresh: "Refresh",
  context: "Diff context", contextHelp: "Save or cancel an unfinished comment before changing context",
  lines: "{count, number} lines", wholeFile: "Whole file", openPath: "Open a file by path", path: "File path", openFile: "Open file",
  compareRevisions: "Compare revisions", base: "Base revision", target: "Target revision", comparison: "Comparison",
  mergeBase: "Since merge base (A...B)", direct: "Between revisions (A..B)", about: "About revision comparisons",
  compareHelp: "Committed work only. Use main → HEAD with merge base for a branch review, or HEAD~3 → HEAD with between revisions for accumulated work. Compare or Refresh resolves revisions again; files use the frozen commits shown in their heading.",
  dismiss: "Dismiss feedback warning", loading: "Loading…", choose: "Choose file", previous: "Previous file", next: "Next file", wrap: "Wrap code",
  opening: "Opening file…", chooseStart: "Choose a file to start reviewing", chooseHelp: "Select a file from the list or open a workspace-relative path above.",
  source: "Review source", currentLine: "Current line {line, number}", deletedLine: "Deleted line {line, number}",
  viewComments: "View {count, number} saved comments at line {line, number}", noLines: "No text lines to review.",
  desktopHint: "Click a line number to comment · Shift-click to extend a range", phoneHint: "Tap a line number to comment · Adjust range in the editor",
  savedReview: "Saved review", sourceFiles: "File", sourceUnstaged: "Git unstaged", sourceStaged: "Git staged", sourceComparison: "Git comparison",
  invalidRange: "Choose a valid range in the current snapshot on one side. Omitted diff lines cannot be selected. Changed snapshots cannot be re-anchored automatically.",
  sourceChanged: "The source changed. Your unfinished comment remains in the draft editor, but cannot be saved against this snapshot. Copy its text before cancelling.",
  finishComment: "Save or cancel the current comment first. Shift-click extends a range on the same side.",
  finishEdit: "Save or cancel the current comment first.",
  saved: "Comment saved. Attach the updated review when ready.", removed: "Comment removed. Attach any remaining feedback again before sending.",
  preferencesFailed: "Review settings could not be saved in this browser. Your choice applies for this panel only.",
  readySession: "Select a ready, unarchived conversation in this workspace before attaching review feedback",
  noSaved: "There are no saved comments to attach",
  attached: "Review attached to this conversation. Send normally; failed sends retain it.",
  changedTab: "Saved feedback changed in another tab. Attach it again before sending.",
  withdrawFailed: "Could not withdraw changed feedback. Remove its composer chip before sending.",
  shutdownFailed: "Could not withdraw review chips during plugin shutdown.",
  earlierAccepted: "An earlier review was accepted. The newer attached review and saved comments were retained.",
  accepted: "Review accepted by the server. Unchanged submitted comments were cleared; later edits were retained.",
  detached: "Review detached from the composer. Saved comments were retained.",
  clearFailed: "The review was accepted, but saved feedback could not be cleared. Check the conversation before attaching it again.",
} as const;

type Values = Record<string, string | number>;
export interface ReviewText {
  /** Accepts stable keys or known English UI strings; unknown backend diagnostics stay verbatim. */
  readonly t: (source: string, values?: Values) => string;
  number(value: number): string;
  readonly direction: "ltr" | "rtl";
}

export function createReviewText(localization?: PluginLocalization): ReviewText {
  const definitions: Record<string, MessageDefinition<Values>> = {};
  const keys = new Map<string, string>();
  for (const [key, source] of Object.entries(reviewSources)) {
    definitions[key] = { message: source, description: `Code Review interface: ${key}. File contents, Git diagnostics and exported feedback are not translated.` };
    keys.set(source, key);
  }
  const messages = localization?.registerMessages("review", definitions);
  return {
    get direction() { return localization?.direction ?? "ltr"; },
    number: (value) => localization?.number(value) ?? String(value),
    t(source, values = {}) {
      const key = Object.hasOwn(definitions, source) ? source : keys.get(source);
      if (key === undefined) return source;
      if (messages !== undefined) return messages.t(key, values);
      // Test/standalone adapters without localization retain readable English.
      return (definitions[key]?.message ?? source).replace(/\{(\w+)(?:, number)?\}/gu, (match, name: string) => String(values[name] ?? match));
    },
  };
}
