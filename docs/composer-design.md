# Composer-chip design and release gate

## Target and status

Version `0.4.0` targets published PI WEB `1.202611.1` and the public composer-chip contract. The source imports `PluginPromptChip` from `@jmfederico/pi-web/plugin-api`; no local shim or private host code is used. The newer minimum supports shared Markdown previews and does not change chip ownership or exported feedback.

See [compatibility results](compatibility.md) for automated verification and current limitations. Publication remains enabled with live-host checks tracked as follow-up work, not publication gates. Standalone checks do not establish end-to-end send admission in a running host.

Reference: [upstream composer documentation](https://github.com/jmfederico/pi-web/blob/98316bd8/docs/plugins.md#attach-text-context-to-a-message).

## Ownership

- **ReviewStore** owns durable comments in browser IndexedDB transactions (with one-time, backup-retaining localStorage migration), keyed by machine/project/workspace. A comment is not deleted merely because it was attached to a conversation.
- **ReviewChips** owns staging and callback bookkeeping for the plugin activation, independent of whether the Review panel is mounted. It retains the exact conversation-bound prompt facade used for each attachment, never a live-selection redirect.
- **PI WEB** owns composer chips, send admission, failed-send retention, and callbacks. Staging happens only from the user's **Attach review to composer** action, never from render.
- **ReviewPanel** owns file loading and unsaved edits. It delegates composer lifecycle decisions instead of reaching into the host DOM or sending messages itself.

## One snapshot per workspace/conversation

Attach creates one labeled `Review (N)` chip containing the sorted Markdown for all saved comments in the workspace. The plugin-local chip id is stable for that workspace; the host additionally scopes it by plugin, machine, and conversation. Reattaching replaces the same chip rather than adding duplicates. Individual comments remain editable/removable in the Review panel.

A ready, unarchived conversation in the panel's workspace is required. The facade is already bound to that conversation: no navigation, selection-service shim, cursor manipulation, or clipboard fallback is needed. Hosts without `setChip`/`removeChip` produce an explicit unsupported-host error rather than reverting to the interim insertion implementation.

## Lifecycle

| Event | Intended behavior |
| --- | --- |
| Attach | Read current saved comments; stage a detached snapshot; retain durable data. |
| Panel closes or selection changes | Host retains the chip in its original conversation; the activation retains its callback. |
| User removes the composer chip | Detach only; keep saved comments for editing or reattachment. |
| Send fails or is queued only locally | No submitted callback; chip and saved comments remain available. |
| Server accepts the prompt | `onRemove("submitted")` clears only comments whose stored fields still equal the submitted snapshot. Later edits and new comments survive. |
| A chip is replaced while Send is in flight | An older callback must not retire the replacement or clear the saved feedback for that newer attachment. |
| Save or remove a comment in the Review panel | Withdraw this workspace's staged copies before mutation. Attach the updated review explicitly. If withdrawal fails, block the mutation and show the error. |
| Another tab changes saved review data | Withdraw this activation's copies, even while the panel is closed, and ask for reattachment. A request already in flight may still be accepted; its callback compares against current storage. |
| Clearing submitted data fails | Preserve saved data, report the problem in the panel, and throw for the host's attributed callback logging. The user checks the conversation before reattaching. |
| Browser reload | Host chips are gone; saved comments remain. Open the target conversation and attach again with a fresh facade/callback. |
| Plugin disposal | Close the notification channel/database and attempt silent chip withdrawal; suppress obsolete asynchronous UI work. Already-started durable writes may complete. |

Acceptance means prompt admission by the server, not that the assistant completed its response. There is no automatic resend or inference from the disappearance of prompt text. A submitted callback always uses its captured workspace and snapshot, even after navigation. Attachments in different conversations are independent snapshots; intentionally attaching to multiple conversations can send the feedback more than once.

## Release gate

Current release procedure:

1. Confirm the supported host's public declarations include `PluginPromptChip` and the documented `setChip`/`removeChip` lifecycle. Keep the supported minimum (`>=1.202611.1`) concretely pinned in the development dependency and lockfile.
2. Re-read published contracts and recent release history; do not assume main's design is frozen. CI checks the minimum and latest published host.
3. Run `npm run verify`, `npm run check:browser`, inspect screenshots, then smoke-test the actual extracted package. The dev-only `fake-indexeddb` factory exercises the adapter on two connections, transaction aborts, migration and open retry/cleanup. Keep verification and audit limitations in [compatibility results](compatibility.md).
4. In a separate test installation, exercise successful and failed sends, chips-only messages, steer/follow-up, selection changes, repeat attachment during an in-flight send, local edits/deletes, simultaneous two-tab saves/acknowledgements, failed/blocked/corrupt migration, retained legacy backups, persistent storage/acknowledgement warnings across remounts, async navigation/disposal, LAN HTTP without Web Locks, BroadcastChannel failure, Git with `diff.submodule=diff`, reload/restaging, disabled-plugin cleanup, and remote-machine scoping. Confirm the server-accepted callback clears only the correct saved feedback. Do not restart the developer's active session daemon as part of this check.
5. Follow [OIDC publishing](releasing.md) for `@compn3rd/pi-web-code-review`. Keep outstanding live-host validation documented and address discovered defects in patch releases. GitHub environment approval is the release gate; the owner-selected direct npm workflow does not require an additional npm stage approval.

There is no scheduled release watcher or automatic installation/restart associated with this gate.
