# PaperDock for Herdr

Keep the terminal visible while reading a document or editing a file in the same tab. Each terminal tab owns a preview strip; a second click can pin a file while the next opens alongside it. Windows desktop beta.

![PaperDock for Herdr](preview.png)

## What you see

The existing tree occupies the layout's Files block. A narrow Explorer header sits above file rows; a collapsible search area lives below. Use theme foreground, muted, border, background and active colors. File and folder glyphs sit left of the names. The adjacent reading pane has a 36-unit strip with closable tabs, italic previews, a dot for unsaved changes, Pin, Detach and Close. Below is an editor or a 34-unit reading toolbar and a scrollable page. A 220-unit outline or slide thumbnail rail can be shown at left. The right edge of the toolbar shows the filename. Use Herdr's UI type and editor font, not a web renderer. No new Agent status indicators.

## How it behaves

Single-click beside the active terminal, reusing a clean preview. Double-click pins. Ctrl+click and middle-click choose an independent tab. Alt+click selects multiple files. Also support lower splits, detached tabs and a no-terminal fallback. Never replace dirty or saving buffers. On interrupted closure, keep separate versions outside the project. Compare saved base text before writing; make stale recovery explicit. A search replacement skips files being edited elsewhere.

Use the wheel or page controls to navigate, Ctrl+F for search, manual drag and Ctrl+C for selectable text. Persist per-file zoom, position and view settings only on interaction. Slide previews keep their original aspect ratio. Opening the original is an explicit action. Cite writes the original basename, page or slide number, and optional selection to the clipboard. No AI requests on opening, selecting or copying text. Existing terminal status, focus and Agent behavior remain the host's responsibility.

## Built from

Install `mods/herdr-paperdock/` with `setup.py` as described in README. No hard links or sibling Mods required. The default root routes a Files panel, a `dock` group, a file editor, or a `reader: true` document view. For a separate layout, clone an existing layout, replace only the block `id: files` with content `{"mod":"herdr-paperdock"}` and opt into the Mod's link handler in the copy. Do not publish the resulting personal layout. Bind shortcuts in scoped GPUI contexts; use `spaces`, `panes`, `focused`, `props`, `shared`, `setShared`, `watchFolder`, `exec`, `nextCommand`, `pane.split`, `pane.focus`, `tab.new` and `tab.select`. No host patch or additional background service.

PowerShell lists Windows files. Git utilities, ripgrep and Poppler provide optional repository helpers, folder search and secondary editor previews. PyMuPDF reads PDF pages, text and metadata; Office automation uses pywin32. Word exports a private read-only copy to PDF; PowerPoint exports native PNGs, thumbnails and character bounds. Use a versioned archive per independently reusable unit with process locks and atomic replacement. Keep drafts separate from evictable previews. Bundled art, syntax definitions, diagram renderer and upstream credits are described in NOTICE.md. The screenshots use original synthetic sample documents.

## Watch out

Do not run converters or pollers in `checking()` mode. Close retained views and cancel outstanding watchers and timers. PowerPoint can share an interactive instance; only close a verified private presentation and never quit the shared application. Restore Word options. Do not bypass Protected View. Archive budget: 512 MiB, 14 days inactive. Office applications and pywin32 are optional; only preview trusted local documents. The base installation requires Herdr App and Python 3.12+; it does not promise OCR, animations, protected documents, or exact selection of every shape. Use `--lang en` or `--lang zh`; advanced and host diagnostics may be English. Do not distribute an installed `machine.js`, which contains local paths.

## Done when
- `herdr-app check` loads the packaged Mod without scheduler warnings. A separate Herdr home can install, upgrade, roll back and uninstall without changing its original layout.
- Opening code, PDF, Word and PowerPoint in sequence preserves pinned tabs; direct document tabs require no shell. A second preview uses cached output.
- Slide thumbnails, text selection, PDF zoom and hot reload remain usable. Closing a pane with an interrupted edit leaves a recoverable draft. An external edit blocks an ordinary stale save.
- Switching the test layout back leaves the original terminal intact. Sample output, settings, credentials, user paths and local layouts never enter the release.
