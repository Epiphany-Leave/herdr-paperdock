import { tr } from './i18n.js';
import { appHome, exec, shared, setShared, notify } from 'herdr';
import { python, gitTools } from './reader-tools.js';
import { readFile, writeFile } from 'fs/promises';
import { div, image } from 'gpui-kit';
import { v_flex, ScrollHandle } from 'gpui-base';

const positions = 'herdr-workbench.documents.positions';
const helper = `${appHome()}/mods/herdr-workbench/office.py`;
const normalized = file => file.replaceAll('\\', '/').toLowerCase();

export function touched(view, cx) {
  if (!view.totalPages || view.loading || view.closed) return;
  view.touchedAt = Date.now();
  if (view.saveScheduled) return;
  view.saveScheduled = true;
  cx.timer.after(180, () => {
    view.saveScheduled = false;
    if (!view.closed) remember(view);
  });
}

export function remember(view) {
  if (!view.file || !view.totalPages || view.error || !view.touchedAt) return;
  const updatedAt = view.touchedAt;
  view.touchedAt = 0;
  const key = normalized(view.file);
  const history = { ...shared(positions) };
  if ((history[key]?.updatedAt ?? 0) > updatedAt) return;
  delete history[key];
  history[key] = { updatedAt, page: view.page, zoom: view.zoom, fitMode: view.fitMode, viewMode: view.viewMode,
    columns: view.columns, showOutline: view.showOutline };
  const keys = Object.keys(history);
  if (keys.length > 128) delete history[keys[0]];
  setShared(positions, history);
}

export function restore(view, file, page) {
  const old = shared(positions)?.[normalized(file)];
  view.slides = /\.pptx?$/i.test(file);
  const p = view.initial ?? {};
  view.initial = null;
  view.touchedAt = 0;
  view.page = Math.max(1, Number(page ?? old?.page) || 1);
  view.zoom = Math.min(3, Math.max(.4, Number(p.zoom ?? old?.zoom) || 1));
  view.showOutline = p.showOutline ?? old?.showOutline ?? (!view.slides && view.defaults.showOutline);
  view.fitMode = p.fitMode ?? old?.fitMode ?? (view.slides ? 'window' : view.defaults.fitMode);
  view.columns = view.slides ? 1 : p.spread != null ? (p.spread ? 2 : 1) : old?.columns ?? view.defaults.columns;
  view.viewMode = view.slides ? 'single' : p.viewMode ?? old?.viewMode ?? view.defaults.viewMode;
  view.matchTheme = !view.slides && view.defaults.matchTheme;
  if (view.slides && !view.thumbs) view.thumbs = ScrollHandle.new();
}

// Word can spend seconds closing add-ins after the final PDF is already immutable.
export async function loadWord(view, file, pdf, ver, cx) {
  const signal = pdf.replace(/\.pdf$/, '.ready');
  const task = exec(python, ['-B', '-I', '-X', 'utf8', helper, file, pdf, 'word', '1', 'signal'],
    { timeout: 120000 }).catch(e => ({ code: 1, stderr: String(e) }));
  while (!view.closed && view.version === ver) {
    const result = await Promise.race([task, cx.sleep(125).then(() => null)]);
    if (result) {
      if (result.code !== 0) throw new Error(result.stderr.trim() || tr("Word conversion failed"));
      return JSON.parse(result.stdout).key;
    }
    let raw;
    try { raw = await readFile(signal, 'utf8'); }
    catch { continue; } // Atomically published only after source validation.
    return JSON.parse(raw).key;
  }
}

export function openPowerPoint(file, cx) {
  cx.spawn(async () => {
    const r = await exec(python, ['-B', '-I', '-X', 'utf8', helper, file, '-', 'launch']);
    if (r.code !== 0) notify({ title: tr("Could not start PowerPoint"), body: r.stderr, level: 'warning' });
  });
}

export function selectSlide(view, cx) {
  const { page, deck } = view;
  if (!deck || !view.totalPages) return;
  if (view.showOutline) cx.timer.after(35, () => {
    if (!view.closed && view.deck === deck && view.showOutline) view.thumbs.scroll_to_item(view.page - 1);
  });
  if (!deck.ready.has(page) && deck.visible !== page) {
    if (deck.wanted !== page) {
      deck.wanted = page;
      writeFile(`${deck.dir}/wanted`, String(page)).catch(() => {});
    }
    return;
  }
  if (!view.pages.has(page)) {
    view.pages.clear();
    view.pages.set(page, { image: `${deck.rel}/slide-${page}.png` });
  }
  const current = view.pages.get(page);
  if (current.lines || current.pending || !deck.ready.has(page)) return;
  current.pending = true;
  cx.spawn(async c => {
    try {
      current.lines = JSON.parse(await readFile(`${deck.dir}/slide-${page}.json`, 'utf8'));
    } catch (e) {
      if (view.deck === deck && !view.closed) view.message = `${tr("Text layer unavailable")}: ${e}`;
    } finally {
      current.pending = false;
    }
    if (!view.closed && view.deck === deck) c.notify();
  });
}

export async function loadSlides(view, file, ver, cx) {
  const dir = `${view.cacheAbs}/deck-${ver}`;
  const deck = view.deck = { dir, rel: `${view.cacheRel}/deck-${ver}`, ready: new Set() };
  const active = () => !view.closed && view.version === ver;
  await exec(`${gitTools}/mkdir.exe`, ['-p', dir]);
  if (!active()) return;
  view.pdf = `${dir}/slides.json`;
  let done = false, result;
  const task = exec(python, ['-B', '-I', '-X', 'utf8', helper, file, view.pdf, 'slides', String(view.page)],
    { timeout: 600000 }).then(r => { result = r; done = true; }, e => { result = { code: 1, stderr: String(e) }; done = true; });
  let last = '';
  while (active()) {
    const final = done;
    if (final && result.code !== 0) throw new Error(result.stderr || tr("PowerPoint export failed"));
    let raw;
    try { raw = await readFile(`${dir}/progress.json`, 'utf8'); }
    catch (e) { if (final) throw e; }
    if (!active()) return;
    if (raw && raw !== last) {
      last = raw;
      const info = JSON.parse(raw);
      view.totalPages = info.count;
      if (!info.count) throw new Error(tr("Empty presentation"));
      view.aspect = info.height / info.width;
      view.page = Math.min(info.count, view.page);
      view.loading = false;
      deck.ready = new Set(info.ready);
      deck.visible = info.visible;
      selectSlide(view, cx);
      cx.notify();
    }
    if (final) break;
    await cx.sleep(last ? 180 : 75);
  }
  await task;
}

export function thumbnails(view, t) {
  return v_flex().id('slide-thumbnails').w(220).h_full().flex_none().bg(t.chrome).p(7).gap(6)
    .overflow_y_scroll().track_scroll(view.thumbs)
    .children(Array.from({ length: view.totalPages }, (_, index) => {
      const n = index + 1, height = Math.round(184 * view.aspect);
      return v_flex().id(`thumb-${n}`).flex_none().p(5).gap(3).rounded(4).cursor_pointer()
        .bg(n === view.page ? t.selected : t.chrome).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { view.handle.focus(); view.goPage(n, cx); })
        .child(view.deck?.ready.has(n) ? image(`${view.deck.rel}/slide-${n}-small.png`).w(184).h(height) : div().w(184).h(height).bg(t.surface))
        .child(div().text_size(11).text_color(t.muted).child(String(n)));
    }));
}
