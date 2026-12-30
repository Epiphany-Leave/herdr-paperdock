# PaperDock for Herdr · 纸坞

**Read, edit, and explore without leaving your terminal.**

[中文说明](#中文说明) · [Demo](media/demo.gif) · [Build recipe](RECIPE.md) · [Releases](https://github.com/Epiphany-Leave/herdr-paperdock/releases)

A Windows community Mod for **Herdr App**. Read a slide deck, check a PDF or edit a source file beside the terminal that needs it. No browser panel, second editor, AI provider or always-on document service required.

![PaperDock dock with native PowerPoint slides and a Files sidebar](preview.png)

**0.1.2-beta** · Windows x64 · tested with Herdr App 0.1.21 and Python 3.12. This is a desktop `herdr-mod`, not a TUI plugin. It does not replace the built-in Files Mod.

[Download the Windows ZIP](https://github.com/Epiphany-Leave/herdr-paperdock/releases/download/v0.1.2-beta/herdr-paperdock-0.1.2-beta.zip) · [Checksums](https://github.com/Epiphany-Leave/herdr-paperdock/releases/download/v0.1.2-beta/SHA256SUMS.txt)

Already using PaperDock 0.1.1-beta? Follow [Upgrade](#upgrade-undo-remove) instead of installing again.

## Before installing

Start Herdr App once and install Python 3.12+. Text, images and spreadsheets need no extra Python packages. Install PyMuPDF for PDF and Word, and pywin32 plus the corresponding desktop app for Word or PowerPoint. Finish Office first-run setup before previewing. PowerPoint does not require PyMuPDF. Git for Windows adds repository helpers; ripgrep enables folder search; Poppler is optional for the secondary editor preview. In PowerShell, from the extracted directory:

```powershell
py -3.12 -m venv .venv
# Optional for PDF / Word:
.\.venv\Scripts\python.exe -m pip install PyMuPDF
# Optional for Word / PowerPoint:
.\.venv\Scripts\python.exe -m pip install pywin32
.\.venv\Scripts\python.exe setup.py doctor
.\.venv\Scripts\python.exe setup.py install --lang en --layout main
herdr-app do layout.switch --name herdr-paperdock
```

Keep the Python environment in place. If you already have these packages, use that interpreter instead. `doctor` and `install` run import and executable checks; they do not download software, start Office, edit PATH or require elevation. After adding Office components, re-run `upgrade` with the same interpreter and tool flags. If detection misses a tool, append `--git "D:\Git" --poppler "D:\poppler\Library\bin" --rg "D:\tools\rg.exe"` as needed. The interpreter must support isolated mode (`-I`). Run Herdr once before cloning `main`.

`--layout main` is optional. It creates a separate `herdr-paperdock` layout with a PaperDock Files block and document link handling, never edits the source layout and does not switch automatically. Without a copy, use **PaperDock: Files** or **PaperDock: Open document** in the command palette. Select `--lang zh` for Chinese. `--home PATH` selects a different Herdr home. Machine-specific locations are generated in the installed copy only.

## Coming from Herdr Workbench 0.1.0-beta

Save or export drafts in the old layout first. Switch to `main` and **install** PaperDock as a new Mod, not as an upgrade. The old Mod, layout, draft history, settings and cached pages are untouched; no files are imported. Keep the previous release if you need its uninstaller. Do not enable both document handlers in one layout.

## Controls

PowerPoint renders the current slide and only the displayed thumbnail group. Use the arrows or wheel on the strip to move between groups. The strip moves below or beside the slide as the pane changes shape. Search reads slide text, not images. Reopening restores the last page and zoom in the current Herdr session.

- **Cite** copies the original filename, page or slide number and only the text you selected. For example: `Atlas.pptx · Slide 3`. No absolute path, full-page extraction, screenshot, automatic paste or submission. Check sensitive selections before sharing; Windows clipboard history and sync settings still apply. Ctrl+C stays text-only.

- Single-click to reuse a preview beside the current terminal. Double-click to pin. Use **Ctrl+click** or the middle button for an independent tab; **Alt+click** selects multiple items. Without a terminal anchor, documents open separately.
- The context menu also offers a lower split and the system application. PaperDock only opens the original in PowerPoint when you request it.
- Drag across selectable text and press **Ctrl+C**. Use **Ctrl+F** to search. PDF supports continuous, single and spread views. PowerPoint uses native slide images and thumbnails. Word is displayed through a PDF intermediate. Office previews are not Office editors; scanned pages have no OCR. Animated effects, passwords and exact text geometry for every complex shape are not supported.
- Source editing, Markdown, images and CSV/XLSX previews share the same dock. External changes block stale saves. Back up and reload before picking a conflicting draft. A draft is not a substitute for saving or version control.
- Local images on other drives are supported. If Herdr cannot read a selected image outside your home directory, PaperDock uses Python to copy that image into its preview cache. It does not request permanent drive-wide access.

## Upgrade, undo, remove

Save your edits, close PaperDock panes and switch back to the original layout first. Run the installer in the **new** release with the interpreter you want to retain. Supply the same language and tool overrides on upgrade. Choose one operation:

```powershell
herdr-app do layout.switch --name main
python setup.py upgrade --lang en
python setup.py rollback
python setup.py uninstall
```

Rollback restores the preceding managed Mod. Uninstall removes the managed copy and its unchanged optional layout, not the original layout or your data. The installer refuses unmanaged destinations and modified components. If you changed the layout, move your copy aside first. Only use the installer on a trusted local Herdr home. Old versions are kept in `data/herdr-paperdock/backups` and can include local machine paths.

## Data and safety

PaperDock reads the folders you browse and the documents you choose. It can run Python, Git utilities, PowerShell, ripgrep, Poppler and Office; explicit file actions can write, move or delete files. Remote editor actions use Herdr's existing machine connection. Native Office previews are for **local trusted files**. Do not use preview as a sandbox. Internet-zone documents are rejected. The Mod does not upload documents or send text to an Agent automatically. Existing optional chat integrations require user action.

Temporary images, archives and plain-text drafts stay under the Herdr home (`data/herdr-paperdock`, `cache/herdr-paperdock`); recent positions and paths are also stored in Herdr shared state. Archives are capped at 512 MiB, with 14-day expiry on maintenance. This limit excludes open sessions, backups and drafts. Treat this directory as private. Never publish an installed copy. Keep important drafts before clearing any local data.

## 中文说明

[下载 Windows 安装包](https://github.com/Epiphany-Leave/herdr-paperdock/releases/download/v0.1.2-beta/herdr-paperdock-0.1.2-beta.zip) · [校验值](https://github.com/Epiphany-Leave/herdr-paperdock/releases/download/v0.1.2-beta/SHA256SUMS.txt)

已安装 PaperDock 0.1.1-beta 的用户请执行下方的 `upgrade`，无需重新安装。新版修复了混合横竖页 PDF 的显示和快速切换文件时的清理问题。预览主目录外的本地图片时，若 Herdr 不允许直接读取，PaperDock 会用 Python 将选中的图片复制到预览缓存，不申请整盘读取权限。

**纸坞：阅读、编辑、探索，不必离开终端。**

从旧版 Herdr Workbench 迁移时，先保存旧草稿，切回 `main`，再以 `install` 全新安装。旧插件、布局和数据保留；草稿、阅读位置与缓存不自动迁移。请勿在同一布局同时启用两个文档处理器。

工具栏的「引用」只把原文件名、页码或幻灯片编号及所选文字复制到剪贴板；不带目录、不截屏、不自动粘贴。Ctrl+C 仍只复制文字。请留意系统剪贴板同步。

Windows 版 Herdr App 原生工作台。可在终端旁预览文档、编辑代码、查看 Markdown、图片、CSV 和 XLSX。Word 转成 PDF 显示，PPT 使用本机 PowerPoint 导出原生幻灯片。不是 Office 编辑器，不含 OCR；不支持密码文档，复杂对象的选字位置可能不精确。

![中文工作台](media/zh.png)

**安装**：先启动一次 Herdr App，安装 Python 3.12 或更高版本。文本、图片、表格不需要额外 Python 包。PDF 和 Word 需要 PyMuPDF；Word 和 PowerPoint 还需 pywin32 和对应桌面应用，并完成首次启动。只看 PPT 无需 PyMuPDF。Git、ripgrep、Poppler 分别用于仓库辅助、文件夹搜索和编辑器备用预览。补装组件后执行 `upgrade`。使用同一个解释器执行：

```powershell
python setup.py doctor
python setup.py install --lang zh --layout main
herdr-app do layout.switch --name herdr-paperdock
```

`doctor` 仅检查，不自动下载或更改系统。路径未识别时可追加 `--git`（Git 根目录）、`--poppler`（bin 目录）、`--rg`（可执行文件）。`--layout main` 创建独立布局，不覆盖现有布局。不想创建布局可省略，使用命令面板的 **PaperDock: Files** 或 **PaperDock: Open document**。`--lang en` 切换英文。主界面、阅读工具和草稿操作提供中英文，部分高级编辑及第三方错误信息仍为英文。

单击预览，双击固定，Ctrl+单击或中键独立打开，Alt+单击多选。没有终端时文档独立打开。拖动选字后 Ctrl+C 复制，Ctrl+F 查找。遇到磁盘冲突时先备份草稿并重载，再核对要恢复的版本。不会自动把内容发给 Agent。

**阅读**：PPT 只渲染当前高清页和显示中的一组缩略图，缩略图根据面板空间放在侧面或下方，可用两端箭头或滚轮翻组。全文搜索读取文字，不逐页转图。同一 Herdr 会话中重新打开可恢复页码和缩放。

**维护**：先保存并关闭工作台，切回原布局。新版目录执行 `python setup.py upgrade --lang zh`，重新传入自定义工具路径。`python setup.py rollback` 回退到上一受管版本，`python setup.py uninstall` 卸载。本地修改会阻止覆盖；卸载保留备份、缓存及草稿。只打开可信本地 Office 文件。草稿和缓存未加密，阅读位置和文件路径可能留在 Herdr 共享状态中，请勿分享安装目录。

## License

AGPL-3.0-only. See [LICENSE](LICENSE) and [third-party notices](NOTICE.md). Based on the MIT file editor by Pablo Werlang and PDF viewer by Milad Zarei Maleki. The Office and archive workers are new implementations. Microsoft Office is required separately. Not affiliated with Herdr or Microsoft.
