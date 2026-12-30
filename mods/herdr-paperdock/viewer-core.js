import { tr } from './i18n.js';
import { machine } from './machine.js';
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar, Input, InputState } from "gpui-base";
import { unlink } from 'fs/promises';
import { python } from './reader-tools.js';
import { ReaderSession } from './reader-session.js';
import { register } from './reader-tabs.js';
import { touched } from './office-view.js';
import { nearest, range } from "./selection.js";
import { remember, restore, loadWord, loadSlides, selectSlide, strip, thumbnails, openPowerPoint } from "./office-view.js";
import {
  appHome,
  checking,
  exec,
  focused,
  home,
  nextCommand,
  panes,
  pickFiles,
  props,
  settings,
  spaces,
  theme,
  watchFolder,
} from "herdr";

const OUTLINE_WIDTH = 220;
const TOOLBAR_HEIGHT = 34;
const VIEWPORT_PAD = 16;
const PAGE_GAP = 12;

function expandPath(path) {
  if (!path || typeof path !== "string") return null;
  if (path === "~") return home();
  if (path.startsWith("~/")) return `${home()}${path.slice(1)}`;
  return path.replaceAll("\\", "/");
}

function basename(path) {
  if (!path) return "";
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function dirname(path) {
  if (!path) return null;
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

function activeFolder() {
  const f = focused();
  if (f?.cwd) return f.cwd;
  const p = f?.pane ? panes().find((x) => x.pane === f.pane) : null;
  if (p?.cwd) return p.cwd;
  return spaces().find((s) => s.active)?.folder || home();
}

function hex6(color, fallback) {
  if (typeof color === "string" && /^#[0-9a-fA-F]{6}/.test(color)) {
    return color.slice(0, 7).toLowerCase();
  }
  return fallback;
}

function loadBoolPref(storageKey, propKey, fallback) {
  const propVal = props()?.[propKey];
  if (typeof propVal === "boolean") return propVal;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "false") return false;
    if (saved === "true") return true;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function loadEnumPref(storageKey, propKey, allowed, fallback) {
  const propVal = props()?.[propKey];
  if (typeof propVal === "string" && allowed.includes(propVal)) return propVal;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && allowed.includes(saved)) return saved;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function savePref(storageKey, value) {
  if (checking()) return;
  try {
    localStorage.setItem(storageKey, String(value));
  } catch {
    // Ignore storage write errors.
  }
}

export const readerViews = new Map();
export default class PdfViewer extends View {
  init(initial, cx) {
    this.groupTab = initial?.groupTab;
    if (this.groupTab) readerViews.set(this.groupTab, this);
    this.initial = this.groupTab ? initial : props() ?? {};
    if (!this.groupTab && this.initial.independent) this.launch = this.initial;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.size = { width: 640, height: 800 };
    this.file = expandPath(this.initial.file);
    this.page = Math.max(1, Number(this.initial.page) || 1);
    this.visStart = this.page;
    this.visEnd = this.page;
    this.totalPages = 0;
    this.aspect = 792 / 612;
    this.zoom = Math.max(0.4, Math.min(3.0, Number(props()?.zoom) || 1));
    this.fitMode = loadEnumPref("herdr-paperdock.reader.fitMode", "fitMode", ["width", "height"], "width");
    this.viewMode = loadEnumPref("herdr-paperdock.reader.viewMode", "viewMode", ["continuous", "single"], "continuous");
    this.matchTheme = loadBoolPref("herdr-paperdock.reader.matchTheme", "matchTheme", false);
    this.showOutline = loadBoolPref("herdr-paperdock.reader.showOutline", "showOutline", false);
    this.version = 0;
    this.outline = [];
    this.outlineLoading = false;
    this.columns = loadBoolPref("herdr-paperdock.reader.spread", "spread", false) ? 2 : 1;
    this.pages = new Map();
    this.matches = [];
    this.searchIndex = -1;
    this.searchToken = 0;
    this.inflight = new Set();
    this.renderId = 0;
    this.loading = false;
    this.error = null;
    this.localPdfs = [];
    this.watch = null;
    this.scrollSyncScheduled = false;
    this.ignoreSyncUntil = 0;
    this.defaults = { columns: this.columns, viewMode: this.viewMode, matchTheme: this.matchTheme,
      fitMode: this.fitMode, showOutline: this.showOutline };
    this.closed = false;

    if (checking()) return;
    this.query = InputState.new({ value: "", placeholder: tr("Search document") });
    this.query.on("submit", (e, cx) => this.findText(cx, e.shift ? -1 : 1));
    this.query.on("focus", () => { this.editing = true; });
    this.query.on("blur", () => { this.editing = false; });

    if (!this.groupTab) this.commands = cx.spawn(async (cx) => {
      while (!this.closed) {
        const cmd = await nextCommand();
        if (this.closed) return;
        if (cmd === "focus") {
          this.handle.focus();
          cx.notify();
        }
      }
    });

    if (this.file) {
      this.openFile(this.file, cx, this.initial.page);
    } else {
      this.scanLocalPdfs(cx);
    }
  }

  async close() {
    if (this.closed) return;
    remember(this);
    if (this.groupTab) readerViews.delete(this.groupTab);
    if (this.registration) register(this, null);
    this.scroll?.release();
    this.closed = true;
    this.commands?.cancel();
    this.query?.release();
    this.watch?.cancel();
    this.watch = null;
    if (checking()) return;
    await this.session?.close();
  }

  pageMetrics() {
    const aspect = this.viewMode === "single" ? this.aspects?.get(this.page) ?? this.aspect : this.aspect;
    const appZoom = Number(settings()?.zoom) || 1;
    const rail = this.slides && this.showOutline ? strip(this) : null;
    const sidebarW = rail ? rail.sideW : this.showOutline ? OUTLINE_WIDTH : 0;
    const availW = Math.max(32, this.size.width / appZoom - sidebarW - VIEWPORT_PAD * 2);
    const availH = Math.max(32, this.size.height / appZoom - (rail?.belowH ?? 0) - TOOLBAR_HEIGHT - VIEWPORT_PAD * 2);
    let baseW;
    let baseH;
    if (this.slides && this.fitMode === "window") {
      baseW = Math.min(availW, availH / aspect);
      baseH = baseW * aspect;
    } else if (this.fitMode === "height") {
      baseH = availH;
      baseW = baseH / aspect;
    } else {
      baseW = (availW - (this.columns - 1) * PAGE_GAP) / this.columns;
      baseH = baseW * aspect;
    }
    const pageW = Math.max(1, Math.round(baseW * this.zoom));
    const pageH = Math.max(1, Math.round(baseH * this.zoom));
    const rowW = Math.max(Math.floor(availW), pageW*this.columns + (this.columns-1)*PAGE_GAP);
    return { appZoom, availW, availH, pageW, pageH, rowW };
  }

  dpiForMetrics(m = this.pageMetrics()) {
    const px = m.pageW * m.appZoom;
    if (px > 1200) return 260;
    if (px > 800) return 200;
    return 150;
  }

  themeSpec(t = theme()) {
    if (!this.matchTheme) return { themed: false, sig: "orig", fg: null, bg: null };
    const fg = hex6(t?.foreground, "#222222");
    const bg = hex6(t?.background, "#ffffff");
    return {
      themed: true,
      sig: `${fg.slice(1)}_${bg.slice(1)}`,
      fg,
      bg,
    };
  }

  cacheKey(page, dpi, sig) {
    return `${page}@${dpi}@${this.version}@${sig}`;
  }

  rowIndex(page) { return Math.floor((page - 1) / this.columns); }

  resetPages() {
    this.session?.close();
    this.session = null;
    this.aspects = new Map();
    this.pdf = null;
    this.deck = null;
    this.inflight = new Set();
    this.pages.clear();
    this.selection = this.drag = null;
    this.searchToken++;
    this.matches = [];
    this.searchIndex = -1;
    this.lastQuery = this.message = "";
  }

  findText(cx, step) {
    const query = this.query.value().trim();
    if (!query || !this.pdf || this.loading) return;
    const token = ++this.searchToken;
    const session = this.session;
    if (query !== this.lastQuery) {
      this.message = tr("Searching…");
      cx.notify();
      cx.spawn(async cx => {
        try {
          await session.search;
          if (session.closed || token !== this.searchToken) return;
          const task = this.slides
            ? session.run('office', [this.file, `${this.session.dir}/index.json`, 'search', query, this.deck.key], 120000)
            : session.run('pages', ['search', this.pdf, query, session.dir], 60000);
          session.search = task.catch(() => {});
          const result = await task;
          if (this.closed || token !== this.searchToken) return;
          if (result.code !== 0) throw new Error(result.stderr);
          this.matches = JSON.parse(result.stdout);
          this.lastQuery = query;
          this.searchIndex = this.matches.findIndex(p => p >= this.page);
          if (this.searchIndex < 0) this.searchIndex = 0;
          this.showMatch(cx);
        } catch (e) {
          if (!this.closed && token === this.searchToken) { this.message = String(e); cx.notify(); }
        }
      });
    } else {
      const n = this.matches.length;
      if (n) this.searchIndex = (this.searchIndex + step + n) % n;
      this.showMatch(cx);
    }
  }

  showMatch(cx) {
    this.message = this.matches.length ? `${this.searchIndex+1}/${this.matches.length} ${tr("matching pages")}` : tr("No results");
    if (this.matches.length) this.goPage(this.matches[this.searchIndex], cx);
    cx.notify();
  }

  scanLocalPdfs(cx) {
    const dir = activeFolder();
    if (!dir) return;
    cx.spawn(async (cx) => {
      try {
        const scan = `import os, sys
for root, dirs, files in os.walk(sys.argv[1]):
    if os.path.relpath(root, sys.argv[1]).count(os.sep) >= 1:
        dirs.clear()
    for name in files:
        if name.lower().endswith('.pdf'):
            print(os.path.join(root, name).replace(os.sep, '/'))`;
        const r = await exec(python, ["-I", "-S", "-X", "utf8", "-c", scan, dir], { timeout: 5000 });
        if (this.closed) return;
        if (r.code === 0) {
          this.localPdfs = r.stdout
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
            .sort()
            .slice(0, 30);
          cx.notify();
        }
      } catch {
        // Ignore scan failures on unreadable folders.
      }
    });
  }

  startWatch(file, cx) {
    this.watch?.cancel();
    this.watch = null;
    const dir = dirname(file);
    if (!dir) return;
    const targetName = basename(file);
    cx.spawn(async (cx) => {
      while (!this.closed && this.file === file) {
        try {
          const w = watchFolder(dir);
          this.watch = w;
          const changed = await w;
          if (this.closed || this.file !== file) break;
          if (!changed.length) break;
          const hit = changed.some((p) => p === file || p === dir || basename(p) === targetName);
          if (hit) {
            await cx.sleep(120);
            if (!this.closed && this.file === file) this.reload(cx);
          }
        } catch {
          break;
        }
      }
    });
  }

  openFile(path, cx, startPage, notifyNow = true) {
    const file = expandPath(path);
    if (!file) return;
    remember(this);
    this.file = file;
    restore(this, file, startPage);
    if (this.launch) {
      cx.timer.after(0, () => { if (!this.closed && this.file === file) register(this, file); });
    }
    this.visStart = this.page;
    this.visEnd = this.page;
    this.totalPages = 0;
    this.outline = [];
    this.outlineLoading = true;
    this.error = null;
    this.loading = true;
    this.version += 1;
    this.resetPages();
    if (notifyNow) cx.notify();

    this.startWatch(file, cx);
    this.loadDocument(file, this.version, cx);
  }

  reload(cx) {
    if (!this.file) return;
    remember(this);
    this.totalPages = 0;
    this.error = null;
    this.loading = true;
    this.outlineLoading = true;
    this.version += 1;
    this.resetPages();
    cx.notify();
    this.loadDocument(this.file, this.version, cx);
  }

  loadDocument(file, ver, cx) {
    cx.spawn(async (cx) => {
      try {
        // Coalesce rapid Explorer replacements before starting any converter.
        if (this.groupTab) await cx.sleep(65);
        if (this.closed || this.version !== ver) return;
        if (!this.slides && machine.pdf === false) throw new Error(tr("PDF and Word previews need PyMuPDF. Install it and run setup.py upgrade."));
        if (this.slides && machine.powerpoint === false) throw new Error(tr("PowerPoint preview needs desktop PowerPoint and pywin32. Run setup.py upgrade after installation."));
        if (/\.docx?$/i.test(file) && machine.word === false) throw new Error(tr("Word preview needs desktop Word and pywin32. Run setup.py upgrade after installation."));
        const session = this.session = new ReaderSession();
        await session.ready;
        if (session.closed) return;
        this.officeKey = null;
        if (this.slides) {
          loadSlides(this, cx);
          return;
        }
        let pdf = file;
        if (/\.docx?$/i.test(file)) {
          pdf = `${session.dir}/office.pdf`;
          const key = await loadWord(this, file, pdf, ver, cx);
          if (session.closed) return;
          this.officeKey = key;
        }
        this.pdf = pdf;
        const spec = this.themeSpec();
        const dpi = this.dpiForMetrics();
        const abs = `${session.dir}/first.png`;
        const info = await session.run('pages', ['open', pdf, String(this.page), String(dpi * 12), abs, spec.sig], 30000);
        if (session.closed) return;
        if (info.code !== 0) throw new Error(info.stderr.trim() || tr("Cannot render page"));
        const data = JSON.parse(info.stdout);
        this.totalPages = data.count;
        this.page = this.visStart = data.page;
        this.visEnd = Math.min(data.count, data.page + 1);
        this.aspect = data.aspect;
        this.aspects.set(data.page, data.aspect);
        this.outline = data.outline;
        this.outlineLoading = false;
        this.pages.set(data.page, { key: this.cacheKey(data.page, dpi, spec.sig), abs,
          image: `${session.rel}/first.png`, lines: data.lines, aspect: data.aspect });
        this.loading = false;
        this.ignoreSyncUntil = Date.now() + 300;
        cx.notify();
        this.ensureVisibleWindow(cx);
        if (this.viewMode === "continuous" && this.page > 1) {
          cx.timer.after(40, (cx) => {
            if (!this.closed && this.version === ver) {
              this.ignoreSyncUntil = Date.now() + 200;
              this.scroll.scroll_to_item(this.rowIndex(this.page));
              cx.notify();
            }
          });
        }
      } catch (e) {
        if (this.closed || this.file !== file || this.version !== ver) return;
        this.error = String(e?.message ?? e);
        this.loading = false;
        cx.notify();
      }
    });
  }

  ensureVisibleWindow(cx, spec = this.themeSpec()) {
    if (!this.pdf || this.loading || this.closed || !this.totalPages || this.error) return;
    if (this.slides) return selectSlide(this, cx);
    const first = this.rowIndex(this.page) * this.columns + 1;
    const continuous = this.viewMode === "continuous";
    const from = Math.max(1, (continuous ? Math.min(this.visStart, first) : first) - 1);
    const metrics = this.pageMetrics();
    // A portrait first page can be followed by many short landscape rows.
    // Extend the window as their real heights become available.
    let last = first;
    if (continuous) {
      let remaining = metrics.availH;
      while (last + this.columns <= this.totalPages) {
        remaining -= this.rowHeight(last, metrics) + PAGE_GAP;
        if (remaining <= 0) break;
        last += this.columns;
      }
    }
    const to = Math.min(this.totalPages, Math.max(last + this.columns - 1, continuous ? this.visEnd : first) + 1);
    this.windowStart = from;
    this.windowEnd = to;
    for (const [p, page] of this.pages) {
      if (p >= from && p <= to) continue;
      this.pages.delete(p);
      unlink(page.abs).catch(() => {});
    }
    const dpi = this.dpiForMetrics(metrics);
    const queue = [this.page];
    for (let p = from; p <= to; p++) if (p !== this.page) queue.push(p);
    for (const p of queue) {
      if (this.inflight.size >= 2) break;
      const key = this.cacheKey(p, dpi, spec.sig);
      if (this.pages.get(p)?.key === key || this.inflight.has(key)) continue;
      this.inflight.add(key);
      const ver = this.version, pdf = this.pdf, session = this.session;
      const name = `p${p}-${++this.renderId}.png`;
      const abs = `${session.dir}/${name}`;
      cx.spawn(async cx => {
        let keep = false;
        try {
          const args = ["render", pdf, String(p), String(dpi*12), abs, spec.sig];
          if (this.officeKey) args.push(this.officeKey);
          const r = await session.run("pages", args, 30000);
          if (session.closed || p < this.windowStart || p > this.windowEnd || dpi !== this.dpiForMetrics() || spec.sig !== this.themeSpec().sig) return;
          if (r.code !== 0) throw new Error(r.stderr.trim() || `${tr("Cannot render page")} ${p}`);
          const { lines, aspect } = JSON.parse(r.stdout);
          this.aspects.set(p, aspect);
          const prior = this.pages.get(p);
          this.pages.set(p, { key, abs, image: `${session.rel}/${name}`, lines, aspect });
          keep = true;
          if (prior && prior.abs !== abs) unlink(prior.abs).catch(() => {});
        } catch (e) {
          if (!this.closed && ver === this.version) this.error = String(e.message ?? e);
        } finally {
          if (!keep) await unlink(abs).catch(() => {});
          if (!session.closed) this.inflight.delete(key);
          if (!session.closed) { this.ensureVisibleWindow(cx); cx.notify(); }
        }
      });
    }
  }

  scheduleScrollSync(cx) {
    if (this.closed || this.viewMode !== "continuous" || this.totalPages < 1) return;
    if (this.scrollSyncScheduled) return;
    this.scrollSyncScheduled = true;
    cx.timer.after(70, (cx) => {
      this.scrollSyncScheduled = false;
      if (!this.closed) this.syncFromScroll(cx);
    });
  }

  syncFromScroll(cx) {
    if (this.viewMode !== "continuous" || this.totalPages < 1) return;
    if (Date.now() < this.ignoreSyncUntil) return;
    const offset = this.scroll.offset();
    const vp = this.scroll.viewport_size();
    const content = this.scroll.content_size();
    if (!vp || vp.height <= 0 || content.height <= vp.height + 1) return;

    const m = this.pageMetrics();
    const y = Math.max(0, Math.abs(offset.y) - VIEWPORT_PAD);
    const rowAt = pos => {
      let p = 1;
      while (p + this.columns <= this.totalPages) {
        pos -= this.rowHeight(p, m) + PAGE_GAP;
        if (pos < 0) break;
        p += this.columns;
      }
      return p;
    };
    const firstVis = rowAt(y);
    const lastVis = Math.min(this.totalPages, rowAt(y + vp.height) + this.columns - 1);
    const current = rowAt(y + vp.height * 0.35);

    const changed = current !== this.page || firstVis !== this.visStart || lastVis !== this.visEnd;
    if (current !== this.page) {
      touched(this, cx);
      if (!this.drag) this.selection = null;
    }
    this.page = current;
    this.visStart = firstVis;
    this.visEnd = lastVis;
    this.ensureVisibleWindow(cx);
    if (changed) cx.notify();
  }

  toggleOutline(cx) {
    this.showOutline = !this.showOutline;
    touched(this, cx);
    if (!this.slides) savePref("herdr-paperdock.reader.showOutline", this.showOutline);
    this.ensureVisibleWindow(cx);
    this.ignoreSyncUntil = Date.now() + 250;
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.rowIndex(this.page));
          cx.notify();
        }
      });
    }
  }

  toggleMatchTheme(cx) {
    if (this.slides) return;
    this.matchTheme = !this.matchTheme;
    savePref("herdr-paperdock.reader.matchTheme", this.matchTheme);
    this.ensureVisibleWindow(cx);
    cx.notify();
  }

  toggleViewMode(cx) {
    if (this.slides) return;
    this.viewMode = this.viewMode === "continuous" ? "single" : "continuous";
    touched(this, cx);
    savePref("herdr-paperdock.reader.viewMode", this.viewMode);
    this.ignoreSyncUntil = Date.now() + 250;
    this.visStart = this.page;
    this.visEnd = Math.min(this.totalPages || this.page, this.page + (this.viewMode === "continuous" ? 1 : 0));
    this.ensureVisibleWindow(cx);
    cx.notify();
    cx.timer.after(40, (cx) => {
      if (this.closed || this.totalPages < 1) return;
      if (this.viewMode === "continuous") {
        this.scroll.scroll_to_item(this.rowIndex(this.page));
      } else {
        this.scroll.scroll_to_item(0);
      }
      cx.notify();
    });
  }

  setFitMode(mode, cx) {
    this.fitMode = mode;
    touched(this, cx);
    this.zoom = 1;
    this.ignoreSyncUntil = Date.now() + 250;
    if (!this.slides) savePref("herdr-paperdock.reader.fitMode", mode);
    this.ensureVisibleWindow(cx);
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.rowIndex(this.page));
          cx.notify();
        }
      });
    } else {
      this.scroll.scroll_to_item(0);
    }
  }

  activeOutlineIndex() {
    let lastBefore = -1;
    for (let i = 0; i < this.outline.length; i++) {
      const p = this.outline[i]?.page;
      if (typeof p !== "number") continue;
      if (p === this.page) return i;
      if (p < this.page) lastBefore = i;
    }
    return lastBefore;
  }

  goPage(next, cx) {
    if (!this.totalPages) return;
    const clamped = Math.max(1, Math.min(this.totalPages, next));
    this.page = clamped;
    this.selection = this.drag = null;
    touched(this, cx);
    this.ignoreSyncUntil = Date.now() + 250;
    this.visStart = clamped;
    this.visEnd = Math.min(this.totalPages, clamped + (this.viewMode === "continuous" ? 1 : 0));
    if (this.viewMode === "continuous") {
      this.scroll.scroll_to_item(this.rowIndex(clamped));
    } else {
      this.scroll.scroll_to_item(0);
    }
    this.ensureVisibleWindow(cx);
    cx.notify();
  }

  setZoom(next, cx) {
    const clamped = Math.round(Math.max(0.4, Math.min(3.0, next)) * 100) / 100;
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    touched(this, cx);
    this.ignoreSyncUntil = Date.now() + 250;
    this.ensureVisibleWindow(cx);
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.rowIndex(this.page));
          cx.notify();
        }
      });
    }
  }

  openChoice(file, cx) {
    if (/\.(pdf|docx?|pptx?)$/i.test(file)) this.openFile(file, cx);
    else { this.message = tr("Choose a PDF, Word or PowerPoint file"); cx.notify(); }
  }

  pick(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: tr("Open document"), multiple: false });
        if (!this.closed && picked?.length) {
          this.openChoice(picked[0], cx);
        }
      } catch (e) {
        if (!this.closed) {
          this.error = String(e?.message ?? e);
          cx.notify();
        }
      }
    });
  }

  onKey(e, cx) {
    const k = (e.key ?? "").toLowerCase();
    const shift = Boolean(e.modifiers?.shift);
    if (this.editing) return;
    if (e.modifiers?.control || e.modifiers?.platform) {
      if (k === "c" && this.selection?.text) {
        cx.write_to_clipboard(this.selection.text);
        this.message = tr("Copied");
        cx.stop_propagation();
        cx.notify();
      } else if (k === "f") {
        this.openSearch(cx);
        cx.stop_propagation();
      }
      return;
    }
    if (k === "escape") {
      this.selection = this.drag = null;
      this.searchOpen = false;
      this.message = "";
      cx.notify();
      return;
    }
    if (this.slides && ["up", "down", "arrowup", "arrowdown"].includes(k)) {
      this.goPage(this.page + (k.endsWith("up") ? -1 : 1), cx);
      cx.stop_propagation();
    } else if (k === "j" || k === "right" || k === "arrowright" || k === "pagedown" || k === "page_down" || k === "space" || k === " ") {
      this.goPage(this.page + this.columns, cx);
      cx.stop_propagation();
    } else if (k === "k" || k === "left" || k === "arrowleft" || k === "pageup" || k === "page_up") {
      this.goPage(this.page - this.columns, cx);
      cx.stop_propagation();
    } else if ((k === "g" && shift) || k === "end") {
      this.goPage(this.totalPages, cx);
      cx.stop_propagation();
    } else if (k === "g" || k === "home") {
      this.goPage(1, cx);
      cx.stop_propagation();
    } else if (k === "+" || k === "=") {
      this.setZoom(this.zoom + 0.2, cx);
      cx.stop_propagation();
    } else if (k === "-") {
      this.setZoom(this.zoom - 0.2, cx);
      cx.stop_propagation();
    } else if (k === "0") {
      this.setZoom(1, cx);
      cx.stop_propagation();
    } else if (k === "w") {
      this.setFitMode("width", cx);
      cx.stop_propagation();
    } else if (k === "h") {
      this.setFitMode("height", cx);
      cx.stop_propagation();
    } else if (k === "v") {
      this.toggleViewMode(cx);
      cx.stop_propagation();
    } else if (k === "t") {
      this.toggleMatchTheme(cx);
      cx.stop_propagation();
    } else if (k === "c") {
      this.toggleOutline(cx);
      cx.stop_propagation();
    } else if (k === "r") {
      this.reload(cx);
      cx.stop_propagation();
    } else if (k === "o") {
      this.pick(cx);
      cx.stop_propagation();
    }
  }

  iconBtn(t, id, iconName, tip, action, disabled = false, active = false) {
    return h_flex()
      .id(id)
      .size(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .tooltip(tip)
      .when(active, (el) => el.bg(t.selected).text_color(t.accent))
      .when(!active, (el) => el.text_color(disabled ? t.dim : t.muted))
      .when(!disabled, (el) =>
        el.cursor_pointer().hover((s) => s.bg(active ? t.selected : t.hover).text_color(active ? t.accent : t.foreground))
      )
      .on_click((_e, cx) => {
        if (!disabled) action(cx);
      })
      .child(svg(`mods/herdr-paperdock/icons/${iconName}.svg`).size(14));
  }

  textBtn(t, id, label, tip, action, disabled = false) {
    return div()
      .id(id)
      .px(6)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .tooltip(tip)
      .text_color(disabled ? t.dim : t.muted)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => {
        if (!disabled) action(cx);
      })
      .child(label);
  }

  renderEmpty(t) {
    return v_flex()
      .id("pdf-empty")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(20)
      .gap(12)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(
            div()
              .id("pdf-pick-main")
              .px(12)
              .py(6)
              .rounded(6)
              .bg(t.accent)
              .text_color(t.accent_foreground)
              .text_size(12.5)
              .font_medium()
              .cursor_pointer()
              .on_click((_e, cx) => this.pick(cx))
              .child(tr("Open document…"))
          )
          .child(div().text_size(12).text_color(t.dim).child(tr("or drop a PDF, Word or PowerPoint file here")))
      )
      .when(this.localPdfs.length > 0, (el) =>
        el
          .child(div().text_size(11.5).font_medium().text_color(t.dim).mt(4).child(tr("PDFs in current folder")))
          .child(
            v_flex()
              .gap(2)
              .children(
                this.localPdfs.map((p, i) =>
                  h_flex()
                    .id(`pdf-local-${i}`)
                    .px(8)
                    .py(5)
                    .rounded(6)
                    .gap(8)
                    .items_center()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => this.openChoice(p, cx))
                    .child(div().text_size(12.5).text_color(t.foreground).truncate().child(basename(p)))
                    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p))
                )
              )
          )
      );
  }

  renderOutline(t) {
    const activeIdx = this.activeOutlineIndex();
    return v_flex()
      .id("pdf-outline")
      .w(OUTLINE_WIDTH)
      .h_full()
      .flex_none()
      .min_h(0)
      .border_r(1)
      .border_color(t.border)
      .bg(t.chrome)
      .child(
        h_flex()
          .h(28)
          .flex_none()
          .px(10)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child(tr("Outline")))
          .when(this.outline.length > 0, (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(String(this.outline.length)))
          )
      )
      .child(
        div()
          .flex_1()
          .w_full()
          .min_h(0)
          .relative()
          .overflow_hidden()
          .child(
            v_flex()
              .id("pdf-outline-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(6)
              .gap(2)
              .when(this.outlineLoading, (el) =>
                el.child(div().p(8).text_size(12).text_color(t.dim).child(tr("Loading outline…")))
              )
              .when(!this.outlineLoading && this.outline.length === 0, (el) =>
                el.child(div().p(8).text_size(12).text_color(t.dim).child(tr("No outline in this PDF")))
              )
              .when(!this.outlineLoading && this.outline.length > 0, (el) =>
                el.children(
                  this.outline.map((item, i) => {
                    const indent = Math.min(item.depth || 0, 4) * 12;
                    const isActive = i === activeIdx;
                    const clickable = typeof item.page === "number" && item.page >= 1;
                    return h_flex()
                      .id(`pdf-toc-${i}`)
                      .pl(8 + indent)
                      .pr(8)
                      .py(4)
                      .gap(6)
                      .rounded(5)
                      .items_center()
                      .when(isActive, (row) => row.bg(t.selected))
                      .when(clickable, (row) => row.cursor_pointer().hover((s) => s.bg(isActive ? t.selected : t.hover)))
                      .on_click((_e, cx) => {
                        if (clickable) this.goPage(item.page, cx);
                      })
                      .child(
                        div()
                          .flex_1()
                          .min_w(0)
                          .truncate()
                          .text_size(item.depth === 0 ? 12.5 : 12)
                          .when(item.depth === 0 || isActive, (txt) => txt.font_medium())
                          .text_color(isActive ? t.accent : item.depth === 0 ? t.foreground : t.muted)
                          .child(item.title)
                      )
                      .when(clickable, (row) =>
                        row.child(div().flex_none().text_size(11).text_color(t.dim).child(String(item.page)))
                      );
                  })
                )
              )
          )
          .child(Scrollbar.vertical("pdf-outline-list").absolute().inset_0())
      );
  }

  openSearch(cx) {
    this.searchOpen = !this.searchOpen;
    if (this.searchOpen) cx.timer.after(40, () => this.query.focus());
    else { this.handle.focus(); this.message = ""; }
    cx.notify();
  }

  selectAt(p, event, cx, start) {
    if (!start && this.drag?.page !== p) return;
    const local = event.local_position;
    const lines = this.pages.get(p)?.lines;
    if (!local || !lines) return;
    const m = this.frameMetrics(p, this.pageMetrics());
    const x = local.x / (m.appZoom*m.pageW), y = local.y / (m.appZoom*m.pageH);
    const pos = nearest(lines, x, y);
    if (start) {
      this.handle.focus();
      this.drag = this.selection = null;
      this.message = lines.length ? "" : tr("This page has no text layer");
      if (pos && pos.dx < .016 && pos.dy < .008) this.drag = { page: p, anchor: pos };
      cx.notify();
    }
    if (!this.drag || !pos) return;
    if (this.drag.end?.row === pos.row && this.drag.end.col === pos.col) return;
    this.drag.end = pos;
    this.selection = { page: p, ...range(lines, this.drag.anchor, pos) };
    cx.notify();
  }

  // Retain only aspect ratios when a row leaves the render window. This keeps
  // measured rows stable without extracting every page at open time.
  rowHeight(page, m) {
    if (this.slides || this.viewMode !== 'continuous' || this.fitMode === 'height') return m.pageH;
    let ratio = this.aspects.get(page) ?? this.aspect;
    if (this.columns === 2 && page < this.totalPages) ratio = Math.max(ratio, this.aspects.get(page + 1) ?? this.aspect);
    return Math.max(1, Math.round(m.pageW * ratio));
  }

  // Use the same fitted box for the image, text overlay and pointer coordinates.
  frameMetrics(p, m) {
    const ratio = this.pages.get(p)?.aspect;
    if (!ratio) return m;
    const first = this.rowIndex(p) * this.columns + 1;
    const pageW = Math.min(m.pageW, this.rowHeight(first, m) / ratio);
    return { ...m, pageW, pageH: pageW * ratio };
  }

  pageFrame(pageNum, m, t) {
    m = this.frameMetrics(pageNum, m);
    const imgPath = this.pages.get(pageNum)?.image;
    return div()
      .id(`pdf-page-frame-${pageNum}`)
      .w(m.pageW)
      .h(m.pageH)
      .flex_none()
      .rounded(4)
      .overflow_hidden()
      .border_1()
      .border_color(t.border)
      .bg(this.matchTheme ? t.background : "#ffffff")
      .relative()
      .when(Boolean(imgPath), el => el
        .cursor_text()
        .on_mouse_down("left", (e, cx) => this.selectAt(pageNum, e, cx, true))
        .on_mouse_move((e, cx) => {
          if (e.pressed_button === "left") this.selectAt(pageNum, e, cx, false);
        })
        .child(image(imgPath).w(m.pageW).h(m.pageH))
        .when(this.selection?.page === pageNum, frame => frame.children(this.selection.rects.map(r =>
          div().absolute().left(r.left*m.pageW).top(r.top*m.pageH)
            .w(r.width*m.pageW).h(r.height*m.pageH).bg("#4285f461")))))
      .when(!imgPath, (el) =>
        el
          .flex()
          .items_center()
          .justify_center()
          .text_size(12)
          .text_color(t.dim)
          .child(`Rendering page ${pageNum}…`)
      );

  }

  renderPageRow(pageNum, m, t, mount) {
    const row = h_flex().id(`pdf-page-row-${pageNum}`).w(m.rowW).h(this.rowHeight(pageNum, m))
      .flex_none().justify_center().items_center().gap(PAGE_GAP);
    if (!mount) return row;
    return row.child(this.pageFrame(pageNum, m, t))
      .when(this.columns === 2 && pageNum < this.totalPages, el =>
        el.child(this.pageFrame(pageNum + 1, m, t)));
  }

  renderViewport(t) {
    const m = this.pageMetrics();
    const scroller = v_flex()
      .id("pdf-viewport")
      .absolute()
      .inset_0()
      .overflow_scroll()
      .track_scroll(this.scroll)
      .p(VIEWPORT_PAD)
      .gap(PAGE_GAP)
      .items_start();

    let filled;
    if (this.error) {
      filled = scroller.child(
        div().p(12).rounded(6).bg(t.raised).text_color(t.blocked).text_size(12.5).child(this.error)
      );
    } else if (this.loading || this.totalPages < 1) {
      filled = scroller.child(
        div()
          .w(m.rowW)
          .h(Math.min(m.pageH, 420))
          .flex()
          .items_center()
          .justify_center()
          .text_size(12.5)
          .text_color(t.dim)
          .child(this.slides ? tr("Loading slide…") : tr("Loading document…"))
      );
    } else if (this.viewMode === "single") {
      filled = scroller.child(this.renderPageRow(this.rowIndex(this.page)*this.columns+1, m, t, true));
    } else {
      const mountStart = Math.max(1, this.visStart - 2);
      const mountEnd = Math.min(this.totalPages, Math.max(this.visEnd + 3, this.windowEnd || 0));
      const rows = [];
      for (let p = 1; p <= this.totalPages; p += this.columns) {
        const mount = (p >= mountStart && p <= mountEnd) || Math.abs(p - this.page) <= 1;
        rows.push(this.renderPageRow(p, m, t, mount));
      }
      filled = scroller.children(rows);
    }

    return div()
      .id("pdf-viewport-wrap")
      .flex_1()
      .w_full()
      .h_full()
      .min_w(0)
      .min_h(0)
      .relative()
      .overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        if (!this.slides || this.zoom > 1 || this.fitMode !== "window") return this.scheduleScrollSync(cx);
        if (!e.delta.y || Date.now() - (this.lastWheel ?? 0) < 170) return;
        this.lastWheel = Date.now();
        this.handle.focus();
        this.goPage(this.page + (e.delta.y < 0 ? 1 : -1), cx);
        cx.stop_propagation();
      })
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button === "left") this.scheduleScrollSync(cx);
      })
      .on_window_mouse_up("left", (_e, cx) => {
        this.drag = null;
        this.scheduleScrollSync(cx);
      })
      .child(filled)
      .child(Scrollbar.new("pdf-viewport").absolute().inset_0());
  }

  render(cx) {
    const t = theme();
    const spec = this.themeSpec(t);
    if (!this.slides && !checking() && this.file && this.totalPages > 0 && !this.loading) {
      const dpi = this.dpiForMetrics();
      const key = this.cacheKey(this.page, dpi, spec.sig);
      if (this.pages.get(this.page)?.key !== key && !this.inflight.has(key)) {
        this.ensureVisibleWindow(cx, spec);
      }
    }

    const hasDoc = Boolean(this.file);
    const rail = this.slides && this.showOutline ? strip(this) : null;
    const pct = `${Math.round(this.zoom * 100)}%`;
    const isFitWidth = this.fitMode === "width" && this.zoom === 1;
    const isFitHeight = this.fitMode === "height" && this.zoom === 1;
    const isContinuous = this.viewMode === "continuous";

    return v_flex()
      .id("herdr-paperdock-root")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.size.width) > 2 || Math.abs(size.height - this.size.height) > 2) {
          this.size = size;
          this.ensureVisibleWindow(cx);
          cx.notify();
        }
      })
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_drop((e, cx) => {
        const file = (e.paths ?? []).find(p => /\.(pdf|docx?|pptx?)$/i.test(p));
        if (file) this.openChoice(file, cx);
      })
      .child(
        h_flex()
          .id("pdf-toolbar")
          .h(TOOLBAR_HEIGHT)
          .flex_none()
          .px(8)
          .gap(2)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(this.iconBtn(t, "pdf-open", "open", tr("Open PDF, Word or PowerPoint (O)"), (cx) => this.pick(cx)))
          .when(hasDoc, (el) =>
            el
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .child(this.iconBtn(t, "pdf-prev", "prev", tr("Previous page (k)"), (cx) => this.goPage(this.page - this.columns, cx), this.rowIndex(this.page) === 0))
              .child(
                div()
                  .px(4)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(this.totalPages ? `${this.page} / ${this.totalPages}` : "…")
              )
              .child(
                this.iconBtn(
                  t,
                  "pdf-next",
                  "next",
                  tr("Next page (j)"),
                  (cx) => this.goPage(this.page + this.columns, cx),
                  !this.totalPages || this.rowIndex(this.page) === this.rowIndex(this.totalPages)
                )
              )
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .child(this.iconBtn(t, "pdf-zout", "zoom-out", tr("Zoom out (-)"), (cx) => this.setZoom(this.zoom - 0.2, cx), this.zoom <= 0.4))
              .child(this.textBtn(t, "pdf-zreset", pct, tr("Reset zoom (0)"), (cx) => this.setZoom(1, cx)))
              .child(this.iconBtn(t, "pdf-zin", "zoom-in", tr("Zoom in (+)"), (cx) => this.setZoom(this.zoom + 0.2, cx), this.zoom >= 3.0))
              .child(this.iconBtn(t, "pdf-fit-w", "fit-width", tr("Fit to width (w)"), (cx) => this.setFitMode("width", cx), false, isFitWidth))
              .child(this.iconBtn(t, "pdf-fit-h", "fit-height", tr("Fit to height (h)"), (cx) => this.setFitMode("height", cx), false, isFitHeight))
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .when(this.slides, row => row
                .child(this.textBtn(t, "fit-window", tr("Fit window"), tr("Use original slide proportions"), cx => this.setFitMode("window", cx)))
                .child(this.textBtn(t, "slide-list", tr("Thumbnails"), tr("Toggle thumbnails (C)"), cx => this.toggleOutline(cx)))
                .child(this.textBtn(t, "ppt-launch", "PowerPoint", tr("Open original in PowerPoint"), cx => openPowerPoint(this.file, cx))))
              .when(!this.slides, row => row.child(
                this.iconBtn(
                  t,
                  "pdf-mode",
                  isContinuous ? "continuous" : "single-page",
                  isContinuous ? tr("Continuous scroll — switch to single page (v)") : tr("Single page — switch to continuous scroll (v)"),
                  (cx) => this.toggleViewMode(cx),
                  false,
                  isContinuous
                )
              )
              .child(this.textBtn(t, "spread", this.columns === 2 ? tr("Single") : tr("Spread"), tr("Toggle single and two-column reading"), cx => {
                this.columns = this.columns === 2 ? 1 : 2;
                savePref("herdr-paperdock.reader.spread", this.columns === 2);
                touched(this, cx);
                this.setFitMode("width", cx);
              })))
              .child(this.textBtn(t, "find", tr("Find"), "Ctrl+F", cx => this.openSearch(cx)))
              .when(this.totalPages > 0 && !this.error && !this.loading, row => row.child(
                this.textBtn(t, "copy-reference", tr("Cite"), tr("Copy filename, page and selected text only"), cx => {
                  const selected = this.selection?.text ? this.selection : null;
                  const label = this.slides ? tr("Slide") : tr("Page");
                  const ref = `${basename(this.file)} · ${label} ${selected?.page ?? this.page}`;
                  cx.write_to_clipboard(selected ? `${ref}\n${selected.text}` : ref);
                  this.message = tr("Copied");
                  cx.notify();
                })
              ))
              .when(this.searchOpen, el => el.child(Input.new(this.query).w(128).h(24).text_size(12).bg(t.raised)))
              .when(Boolean(this.message), el => el.child(div().text_size(11).text_color(t.muted).child(this.message)))
              .when(!this.slides, row => row
                .child(this.iconBtn(t, "pdf-toc", "toc", tr("Toggle outline (c)"), (cx) => this.toggleOutline(cx), false, this.showOutline))
                .child(this.iconBtn(t, "pdf-theme", "theme", tr("Match Herdr theme (t)"), (cx) => this.toggleMatchTheme(cx), false, this.matchTheme)))
              .child(this.iconBtn(t, "pdf-reload", "reload", tr("Reload PDF (r)"), (cx) => this.reload(cx)))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_right()
                  .pl(6)
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child(basename(this.file))
              )
          )
          .when(!hasDoc, (el) =>
            el.child(div().flex_1().text_right().text_size(11.5).text_color(t.dim).child("PaperDock for Herdr"))
          )
      )
      .child(
        hasDoc
          ? (rail?.bottom ? v_flex() : h_flex())
              .flex_1()
              .w_full()
              .min_h(0)
              .overflow_hidden()
              .items_start()
              .when(this.showOutline && !rail?.bottom, el => el.child(rail ? thumbnails(this, t, rail) : this.renderOutline(t)))
              .child(this.renderViewport(t))
              .when(rail?.bottom === true, el => el.child(thumbnails(this, t, rail)))
          : this.renderEmpty(t)
      );
  }
}
