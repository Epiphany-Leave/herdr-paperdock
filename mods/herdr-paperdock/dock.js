import { tr } from './i18n.js';
import { panes, focused, run, shared, setShared, spaces, notify } from 'herdr';
import { div } from 'gpui-kit';
import { independent } from './reader-tabs.js';
import { remember } from './office-view.js';
import { h_flex, v_flex } from 'gpui-base';
import { splitPathInfo, resolveAbsolutePath } from './file-logic.js';

const KEY = 'herdr-paperdock.docks';
const activeTab = () => spaces().find(s => s.active)?.tabs.find(t => t.active);
export const isDocument = file => /\.(pdf|docx?|pptx?)$/i.test(file);
const liveDock = (pane, tab) => panes().some(p => p.tab === tab && p.pane === pane && p.mod === 'herdr-paperdock');

// A tab may have a right and a bottom group. Only a terminal can be the split anchor.
export function routeDock(request, direction = 'right') {
  const tab = activeTab()?.id;
  const members = panes().filter(p => p.tab === tab);
  const terminals = members.filter(p => p.terminal);
  const anchor = terminals.find(p => p.pane === focused()?.pane) ?? terminals[0];
  if (!tab || !anchor) return false;
  const key = `${tab}:${direction}`;
  const docks = { ...shared(KEY) };
  const old = docks[key];
  const live = liveDock(old?.pane, tab);
  const pending = old && !old.pane && Date.now() - old.created < 2000;
  if (live || pending) {
    docks[key] = { ...old, queue: [...(old.queue ?? []), request] };
    setShared(KEY, docks);
    if (live) run('pane.focus', { pane: old.pane });
    return true;
  }
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  docks[key] = { token, created: Date.now(), queue: [] };
  setShared(KEY, docks);
  run('pane.split', { pane: anchor.pane, direction, mod: 'herdr-paperdock', props: {
    dock: { tab, key, token, before: members.map(p => p.pane), initial: request }
  }});
  return true;
}

export class Dock {
  constructor(owner, spec, pane) {
    this.owner = owner;
    this.spec = spec;
    this.pane = pane;
    this.group = owner.group(spec.tab);
  }

  // The host may construct a second, unmounted pane while splitting. Only a
  // measured dock may consume Explorer requests or own retained file views.
  mount(cx) {
    if (this.closed || this.refreshTask) return;
    const { spec, owner } = this;
    this.refreshTask = cx.timer.every(1000, c => {
      if (this.closed || focused()?.tab !== spec.tab) return;
      if (!this.started || shared(KEY)?.[spec.key]?.queue?.length) this.consume(c);
      const state = this.group.tabs.map(t => {
        const ed = owner.editors.get(t.id);
        if (ed?.groupPromoted || ed?.dirty) t.preview = false;
        return `${t.id}:${!!ed?.dirty}:${t.preview}:${ed?.file}`;
      }).join('|');
      if (state !== this.state) { this.state = state; c.notify(); }
    });
    this.schedule(cx);
  }

  schedule(cx) {
    if (this.scheduled || this.closed || !this.refreshTask) return;
    this.scheduled = cx.timer.after(0, cx => {
      this.scheduled = null;
      if (!this.closed) this.consume(cx);
    });
  }

  consume(cx) {
    const { tab, key, token, before, initial } = this.spec;
    if (!liveDock(this.pane, tab)) {
      this.pane = panes().find(p => p.tab === tab && p.mod === 'herdr-paperdock' && !before.includes(p.pane))?.pane;
      if (!this.pane) return;
    }
    const docks = { ...shared(KEY) };
    const entry = docks[key];
    if (entry && entry.token !== token) return;
    const requests = [...(entry?.queue ?? [])];
    if (!this.started) { requests.unshift(initial); this.started = true; }
    if (!requests.length && entry?.pane === this.pane) return;
    docks[key] = { token, pane: this.pane, queue: [] };
    setShared(KEY, docks);
    const last = this.group.tabs.find(t => t.id === this.group.selected);
    if (last?.reader) remember(last.reader);
    const replaceable = request => !request.permanent && !request.find &&
      !this.group.tabs.some(t => this.owner.matches(t, request));
    for (let i = 0; i < requests.length; i++) {
      const request = requests[i];
      if (i + 1 < requests.length && replaceable(request) && replaceable(requests[i + 1])) continue;
      this.owner.open({ ...request, space: tab }, cx);
    }
    this.owner.publishSelection(this.group);
    cx.notify();
  }

  isBusy(tab) {
    const ed = this.owner.editors.get(tab.id);
    return ed?.dirty || ed?.saving || (ed?.code && ed.code.value() !== ed.preparedText);
  }

  closePane() {
    if (this.group.tabs.some(tab => this.isBusy(tab))) {
      notify({ title: tr("Save your edits first"), body: tr("This pane contains unsaved changes and will stay open."), level: 'warning' });
      return;
    }
    if (liveDock(this.pane, this.spec.tab)) run('pane.close', { pane: this.pane });
  }

  detach(tab) {
    if (this.isBusy(tab)) {
      notify({ title: tr("Save your edits first"), body: tr("Save before opening in a separate tab."), level: 'warning' });
      return;
    }
    const editor = this.owner.editors.get(tab.id);
    const file = editor?.file ?? tab.file;
    if (!tab.on && isDocument(file)) {
      if (tab.reader) remember(tab.reader);
      if (!independent(resolveAbsolutePath(tab.folder, file).replaceAll('\\', '/'))) return;
    } else {
      run('tab.new', { name: splitPathInfo(file).base, mod: 'herdr-paperdock', props:
        { folder: tab.folder, file, on: tab.on, viewMode: editor?.viewMode, zoom: editor?.imageZoom, scrollY: editor?.mdScrollY } });
    }
    this.owner.closeTab(this.group, tab);
    if (!this.group.tabs.length) this.closePane();
  }

  release() {
    this.closed = true;
    this.scheduled?.cancel();
    if (!this.refreshTask) return;
    this.refreshTask.cancel();
    const docks = { ...shared(KEY) };
    if (docks[this.spec.key]?.token === this.spec.token) {
      delete docks[this.spec.key];
      setShared(KEY, docks);
    }
  }

  render(t, cx) {
    if (shared(KEY)?.[this.spec.key]?.queue?.length) this.schedule(cx);
    const group = this.group;
    const active = group.tabs.find(tab => tab.id === group.selected);
    if (active && this.owner.editors.get(active.id)?.groupPromoted) active.preview = false;
    const button = (id, text, tip, action) => div().id(id).flex_none().px(6).py(4).rounded(4)
      .text_size(12).text_color(t.muted).cursor_pointer().tooltip(tip).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); action(); cx.notify(); }).child(text);
    return v_flex().id('paperdock-reading-group').size_full().min_w(0).min_h(0).bg(t.background)
      .on_size_change((size, c) => { if (size.width > 0 && size.height > 0) this.mount(c); })
      .child(h_flex().h(36).flex_none().px(5).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(h_flex().id('reading-tabs').flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar()
          .children(group.tabs.map(tab => this.owner.renderTab(group, tab, t))))
        .when(!!active, row => row
          .child(button('pin', active.preview ? tr("Pin") : tr("Pinned"), tr("Prevent replacement by the next preview"), () => { active.preview = false; }))
          .child(button('detach', tr("Detach"), tr("Move to a separate tab"), () => this.detach(active))))
        .child(button('close-dock', '×', tr("Close reading pane"), () => this.closePane())))
      .child(div().flex_1().min_h(0).min_w(0).overflow_hidden().child(active?.entity ?? div().p(12).child(tr("Choose a file in Files"))));
  }
}
