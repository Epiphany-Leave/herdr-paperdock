# Herdr Workbench

[中文说明](#中文说明) · [Demo](media/demo.gif) · [Build recipe](RECIPE.md) · [Releases](https://github.com/Epiphany-Leave/herdr-workbench/releases)

A Windows community Mod for **Herdr App**. Read a slide deck, check a PDF or edit a source file beside the terminal that needs it. No browser panel, second editor, AI provider or always-on document service required.

![Workbench dock with native PowerPoint slides and a Files sidebar](preview.png)

**0.1.0-beta** · Windows x64 · tested with Herdr App 0.1.21 and Python 3.12. This is a desktop `herdr-mod`, not a TUI plugin. It does not replace the built-in Files Mod.

## Before installing

Use the official Windows desktop builds of Word and PowerPoint with first-run setup complete. Install Python 3.12+, Git for Windows, ripgrep and Poppler (`pdfinfo.exe`, `pdftoppm.exe`). Use a Python environment containing PyMuPDF, Pillow and pywin32. From the extracted release directory, in PowerShell:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install PyMuPDF Pillow pywin32
.\.venv\Scripts\python.exe setup.py doctor
.\.venv\Scripts\python.exe setup.py install --lang en --layout main
herdr-app do layout.switch --name herdr-workbench
```

Keep the Python environment in place. If you already have these packages, use that interpreter instead. `doctor` and `install` run import and executable checks; they do not download software, start Office, edit PATH or require elevation. They require the full set of dependencies for this beta. If detection misses a tool, append `--git "D:\Git" --poppler "D:\poppler\Library\bin" --rg "D:\tools\rg.exe"` as needed. The interpreter must support isolated mode (`-I`). Run Herdr once before cloning `main`.

`--layout main` is optional. It creates a separate `herdr-workbench` layout with a Workbench Files block and document link handling, never edits the source layout and does not switch automatically. Without a copy, use **Workbench: Files** or **Workbench: Open document** in the command palette. Select `--lang zh` for Chinese. `--home PATH` selects a different Herdr home. Machine-specific locations are generated in the installed copy only.

## Controls

- Single-click to reuse a preview beside the current terminal. Double-click to pin. Use **Ctrl+click** or the middle button for an independent tab; **Alt+click** selects multiple items. Without a terminal anchor, documents open separately.
- The context menu also offers a lower split and the system application. Workbench only opens the original in PowerPoint when you request it.
- Drag across selectable text and press **Ctrl+C**. Use **Ctrl+F** to search. PDF supports continuous, single and spread views. PowerPoint uses native slide images and thumbnails. Word is displayed through a PDF intermediate. Office previews are not Office editors; scanned pages have no OCR. Animated effects, passwords and exact text geometry for every complex shape are not supported.
- Source editing, Markdown, images and CSV/XLSX previews share the same dock. External changes block stale saves. Back up and reload before picking a conflicting draft. A draft is not a substitute for saving or version control.

## Upgrade, undo, remove

Save your edits, close Workbench panes and switch back to the original layout first. Run the installer in the **new** release with the interpreter you want to retain. Supply the same language and tool overrides on upgrade. Choose one operation:

```powershell
herdr-app do layout.switch --name main
python setup.py upgrade --lang en
python setup.py rollback
python setup.py uninstall
```

Rollback restores the preceding managed Mod. Uninstall removes the managed copy and its unchanged optional layout, not the original layout or your data. The installer refuses unmanaged destinations and modified components. If you changed the layout, move your copy aside first. Only use the installer on a trusted local Herdr home. Old versions are kept in `data/herdr-workbench/backups` and can include local machine paths.

## Data and safety

Workbench reads the folders you browse and the documents you choose. It can run Python, Git utilities, PowerShell, ripgrep, Poppler and Office; explicit file actions can write, move or delete files. Remote editor actions use Herdr's existing machine connection. Native Office previews are for **local trusted files**. Do not use preview as a sandbox. Internet-zone documents are rejected. The Mod does not upload documents or send text to an Agent automatically. Existing optional chat integrations require user action.

Temporary images, archives and plain-text drafts stay under the Herdr home (`data/herdr-workbench`, `cache/herdr-workbench`); recent positions and paths are also stored in Herdr shared state. Archives are capped at 512 MiB, with 14-day expiry on maintenance. This limit excludes open sessions, backups and drafts. Treat this directory as private. Never publish an installed copy. Keep important drafts before clearing any local data.

## 中文说明

Windows 版 Herdr App 原生工作台。可在终端旁预览文档、编辑代码、查看 Markdown、图片、CSV 和 XLSX。Word 转成 PDF 显示，PPT 使用本机 PowerPoint 导出原生幻灯片。不是 Office 编辑器，不含 OCR；不支持密码文档，复杂对象的选字位置可能不精确。

![中文工作台](media/zh.png)

**安装**：先运行一次 Herdr App。准备 Python 3.12 以上、Git for Windows、ripgrep、Poppler 和已完成首次启动的桌面版 Word、PowerPoint。在解压目录打开 PowerShell，按上方示例建立并保留虚拟环境，安装 PyMuPDF、Pillow、pywin32。使用同一个解释器执行：

```powershell
python setup.py doctor
python setup.py install --lang zh --layout main
herdr-app do layout.switch --name herdr-workbench
```

`doctor` 仅检查，不自动下载或更改系统。路径未识别时可追加 `--git`（Git 根目录）、`--poppler`（bin 目录）、`--rg`（可执行文件）。`--layout main` 创建独立布局，不覆盖现有布局。不想创建布局可省略，使用命令面板的 **Workbench: Files** 或 **Workbench: Open document**。`--lang en` 切换英文。主界面、阅读工具和草稿操作提供中英文，部分高级编辑及第三方错误信息仍为英文。

单击预览，双击固定，Ctrl+单击或中键独立打开，Alt+单击多选。没有终端时文档独立打开。拖动选字后 Ctrl+C 复制，Ctrl+F 查找。遇到磁盘冲突时先备份草稿并重载，再核对要恢复的版本。不会自动把内容发给 Agent。

**维护**：先保存并关闭工作台，切回原布局。新版目录执行 `python setup.py upgrade --lang zh`，重新传入自定义工具路径。`python setup.py rollback` 回退到上一受管版本，`python setup.py uninstall` 卸载。本地修改会阻止覆盖；卸载保留备份、缓存及草稿。只打开可信本地 Office 文件。草稿和缓存未加密，阅读位置和文件路径可能留在 Herdr 共享状态中，请勿分享安装目录。

## License

AGPL-3.0-only. See [LICENSE](LICENSE) and [third-party notices](NOTICE.md). Based on the MIT file editor by Pablo Werlang and PDF viewer by Milad Zarei Maleki. The Office and archive workers are new implementations. Microsoft Office is required separately. Not affiliated with Herdr or Microsoft.
