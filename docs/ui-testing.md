# UI test and review workflow

## Local gate

```sh
npm ci --ignore-scripts
npx playwright install chromium
npm run verify
npm run check:browser
```

On Linux CI, install browser libraries with `npx playwright install --with-deps chromium`.
`check:browser` uses the built production bundle; rebuild after source edits. It now uses the project's pinned Playwright dependency by default (an explicit Playwright module path remains supported).

The GitHub Actions **Review UI** workflow runs the same gates for pull requests, main pushes and manual dispatch against PI WEB `1.202611.1` (the pinned minimum) and the latest published host. Latest-host installation leaves the committed lockfile unchanged. Screenshots are uploaded as `review-ui-screenshots-<host>`, including partial output on failure. Locally they are in ignored `artifacts/review-ui/`.

## Automated coverage

- Type checking, lint, unit tests and standalone artifact checks.
- Server v5 rejects non-workspace scopes without launching Git.
- DOM tests exercise live translated labels, RTL direction, draft preservation, Markdown machine/text forwarding and localization observer cleanup.
- Real Git staged/unstaged tests proving whole-file context uses the correct endpoint, highlights additions/deletions and does not modify the index.
- Server validation rejects malformed/unbounded context arguments.
- Production Chromium checks expand and collapse context, preserve saved-comment markers/fingerprints, and disable context changes during a draft.
- Mouse-wheel checks cover desktop diffs that overflow by only a few pixels as well as long diffs. The viewer scrolls without moving the host slot, and unwrapped lines pan on the viewer.
- Narrow and short fixture slots use only the host slot for vertical diff scrolling. Resizing across scroll modes preserves the visible line, and selecting a different file reveals its heading.
- Fixture detach/reattach retains file and scroll offsets, including when a frozen comparison reattaches to a replacement slot. Live chat navigation is checked separately.
- Existing workbench/focus, dark/light, 360/390/430px overflow, wrapping, modal keyboard containment, editor range, draft and composer checks remain enabled.

## Human screenshot review

Inspect the artifact images before merging; these are review evidence, not pixel-diff baselines.

1. `expanded-desktop.png` and `expanded-phone.png`: unchanged surrounding lines remain legible, additions/deletions retain distinct backgrounds and signs, and line numbers align.
2. Workbench/focus desktop and light images: context selector is clearly labelled, compact and does not crowd navigation.
3. Phone images: no page-level horizontal overflow, controls remain reachable, dialogs and editor are usable.
4. Check the terminal assertion result as well as screenshots: a screenshot alone cannot prove scroll restoration or saved-comment safety.

## Live-host follow-up acceptance

The automated fixture supplies sample peer, stylesheet and Markdown facades. It is not a live PI WEB test or a test of the host's sanitizer, syntax extensions or actual shared CSS. Live checks remain follow-up work under the [release gate](composer-design.md#release-gate). In a safely installed development copy, verify:

- Confirm shared Markdown syntax extensions, safe-link/image policy, theme adoption and live language changes with a retained draft. Test a narrow panel using both mouse and coarse-pointer input; file rows should stay compact.
- Open a real long diff in a shorter desktop window. The wheel should move the diff without an extra outer scrollbar. Scroll vertically/horizontally, switch to chat and back, and repeat with a draft and with Compare. Confirm frozen endpoints do not unexpectedly move.
- Repeat in a narrow Review panel or with a very short workspace slot (for example with host notices open). The host scroll container should take over and the Files and Notes sheets should remain reachable.
- Expand 3 → 20 → 100 → Whole file, then collapse; keep the same changed lines in focus. Try staged-only content, a deleted file, multiple hunks, and a comparison whose target differs from the working tree.
- Verify binary/oversized errors are visible and smaller context can be reopened. Verify Refresh notices actual source changes.
- Reload/switch workspaces and confirm documented scope: navigation state is activation-local; saved comments are durable.

Do not restart a live session daemon as part of automated UI checks. Installing an updated server plugin requires a separately approved, safe restart outside active sessions.
