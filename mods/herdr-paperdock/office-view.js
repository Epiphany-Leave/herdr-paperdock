import { tr } from './i18n.js';
import { appHome, exec, shared, setShared, notify, settings } from 'herdr';
import { python } from './reader-tools.js';
import { readFile, writeFile } from 'fs/promises';
import { div, image } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';

const positions = 'herdr-paperdock.documents.positions';
const helper = `${appHome()}/mods/herdr-paperdock/office.py`;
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
}

// Word can spend seconds closing add-ins after the final PDF is already immutable.
export async function loadWord(view, file, pdf, ver, cx) {
  const signal = pdf.replace(/\.pdf$/, '.ready');
  const task = view.session.run('office', [file, pdf, 'word', '1', 'signal'], 120000).catch(e => ({ code: 1, stderr: String(e) }));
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

// Prefer the edge that leaves more space for a fitted slide. Only mount the visible strip.
export function strip(view) {
  const zoom = Number(settings()?.zoom) || 1;
  const w = view.size.width / zoom - 24, h = view.size.height / zoom - 58;
  const aspect = view.aspect;
  const sideW = Math.min(200, Math.max(100, Math.floor(w * .21)));
  const belowH = Math.min(126, Math.max(74, Math.floor(h * .21)));
  const bottom = Math.min(w, (h - belowH) / aspect) > Math.min(w - sideW, h / aspect);
  const width = bottom ? Math.min(168, (belowH - 32) / aspect) : Math.min(sideW - 16, 144 / aspect);
  const height = width * aspect;
  const count = Math.max(1, Math.min(12, Math.floor(((bottom ? w : h) - 58) / (bottom ? width + 12 : height + 32))));
  const start = Math.max(1, Math.min(view.totalPages - count + 1, view.page - Math.floor(count / 2)));
  const pages = Array.from({ length: Math.min(count, view.totalPages) }, (_, i) => start + i);
  return { bottom, width, height, pages, count, sideW: bottom ? 0 : sideW, belowH: bottom ? belowH : 0 };
}

function accept(view, deck, info, cx) {
  if (!info.count) throw new Error(tr('Empty presentation'));
  if (deck.key && info.key !== deck.key) throw new Error('Document changed. Reload the document.');
  if (!deck.key) {
    deck.key = info.key;
    view.totalPages = info.count;
    view.aspect = info.height / info.width;
    view.page = Math.min(info.count, view.page);
    view.loading = false;
  }
  for (const n of info.thumbs) deck.thumbs.add(n);
  if (info.ready) { deck.ready.add(info.page); deck.completed = info.seq; }
  if (info.page === view.page && (info.visible || info.ready)) deck.visible = info.page;
  selectSlide(view, cx);
  cx.notify();
}

async function pump(view, deck, cx) {
  const session = view.session;
  const args = [view.file, view.pdf, 'slides'];
  while (!session.closed) {
    let done = false, result, sent = deck.request.seq;
    const task = session.run('office', [...args, JSON.stringify(deck.request), deck.key || ''], 600000)
      .then(r => { result = r; done = true; }, e => { result = { code: 1, stderr: String(e) }; done = true; });
    let last = '';
    while (!done && !session.closed) {
      if (sent !== deck.request.seq) {
        const request = deck.request;
        try {
          await writeFile(`${session.dir}/wanted`, JSON.stringify(request));
          sent = request.seq;
          deck.writeFailures = 0;
        } catch (error) {
          if (session.closed) return;
          // Windows may briefly deny replacement while the worker reads.
          if (!/busy|sharing|access|os error 32/i.test(String(error)) || ++deck.writeFailures > 3) throw error;
        }
      }
      const raw = await readFile(`${session.dir}/progress.json`, 'utf8').catch(() => null);
      if (session.closed) return;
      if (raw && raw !== last) {
        last = raw;
        const info = JSON.parse(raw);
        if (info.seq >= deck.started) accept(view, deck, info, cx);
      }
      if (!done) await cx.sleep(!last || sent !== deck.completed ? 55 : 140);
    }
    await task;
    if (session.closed) return;
    if (result.code !== 0) throw new Error(result.stderr || tr('PowerPoint export failed'));
    const final = JSON.parse(result.stdout);
    accept(view, deck, final, cx);
    deck.finished = final.seq;
    if (deck.request.seq === final.seq) return;
    deck.started = deck.request.seq;
  }
}

export function selectSlide(view, cx) {
  const { page, deck } = view;
  if (!deck || view.closed || view.error) return;
  if (deck.visible !== page) deck.visible = null;
  const thumbs = view.showOutline && view.totalPages ? strip(view).pages : [];
  const signature = `${page}:${thumbs.join(',')}`;
  if (signature !== deck.signature) {
    deck.signature = signature;
    const missing = thumbs.filter(n => !deck.thumbs.has(n));
    if (deck.running || !deck.ready.has(page) || missing.length) {
      deck.request = { seq: ++deck.seq, page, thumbs: missing };
      if (!deck.running) {
        deck.running = true;
        deck.started = deck.seq;
        cx.spawn(async c => {
          try {
            await c.sleep(35);
            if (view.closed || view.deck !== deck) return;
            do {
              await pump(view, deck, c);
            } while (view.deck === deck && !view.closed && deck.finished !== deck.seq);
          } catch (e) {
            if (!view.closed && view.deck === deck) {
              view.error = String(e.message ?? e);
              view.loading = false;
              c.notify();
            }
          } finally { deck.running = false; }
        });
      }
    }
  }
  if (!deck.ready.has(page) && deck.visible !== page) return;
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
    } finally { current.pending = false; }
    if (!view.closed && view.deck === deck) c.notify();
  });
}

export function loadSlides(view, cx) {
  const { dir, rel } = view.session;
  view.deck = { dir, rel, ready: new Set(), thumbs: new Set(), seq: 0, writeFailures: 0 };
  view.pdf = `${dir}/slides.json`;
  selectSlide(view, cx);
}

export function thumbnails(view, t, layout) {
  const { bottom, width, height, pages, count, sideW, belowH } = layout;
  const jump = (delta, cx) => view.goPage(view.page + delta * count, cx);
  const arrow = delta => div().id(`strip-${delta}`).cursor_pointer().px(5).text_color(t.dim)
    .on_click((_, cx) => jump(delta, cx)).child(delta < 0 ? '‹' : '›');
  return (bottom ? h_flex().h(belowH).w_full() : v_flex().w(sideW).h_full())
    .id('slide-thumbnails').flex_none().bg(t.chrome).gap(4).items_center().justify_center().overflow_hidden()
    .on_scroll_wheel((e, cx) => {
      if (!e.delta.y || Date.now() - (view.stripWheel ?? 0) < 150) return;
      view.stripWheel = Date.now();
      jump(e.delta.y < 0 ? 1 : -1, cx);
      cx.stop_propagation();
    })
    .when(count < view.totalPages, el => el.child(arrow(-1)))
    .children(pages.map(n => v_flex().id(`thumb-${n}`).flex_none().p(4).gap(2).rounded(4).cursor_pointer()
      .bg(n === view.page ? t.selected : t.chrome).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { view.handle.focus(); view.goPage(n, cx); })
      .child(view.deck?.thumbs.has(n) ? image(`${view.deck.rel}/slide-${n}-small.png`).w(width).h(height) : div().w(width).h(height).bg(t.surface))
      .child(div().text_size(11).text_color(t.muted).child(String(n)))))
    .when(count < view.totalPages, el => el.child(arrow(1)));
}
