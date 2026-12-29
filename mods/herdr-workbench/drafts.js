import { tr } from './i18n.js';
import { appHome, notify, panes, shared, setShared } from 'herdr';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { resolveAbsolutePath } from './file-logic.js';

const RECOVERY = 'herdr-workbench.recovery';
const DIRTY = 'herdr-workbench.liveChanges';
const dir = `${appHome()}/data/herdr-workbench`;
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const key = (on, root, file) => {
  const path = resolveAbsolutePath(root, file).replaceAll('\\', '/');
  return JSON.stringify([on || null, on ? path : path.toLowerCase()]);
};

export function publishDirty(ed) {
  const next = !ed.closed && (ed.dirty || ed.saving) ? key(ed.on, ed.root, ed.file) : null;
  if ((ed.published ?? null) === next) return;
  ed.registration ??= uid();
  const entries = { ...shared(DIRTY) };
  if (next) entries[ed.registration] = { file: next, tab: ed.dockKey?.split(':')[0] ?? ed.tabId,
    pane: ed.dockKey ? shared('herdr-workbench.docks')?.[ed.dockKey]?.pane : null };
  else delete entries[ed.registration];
  ed.published = next;
  setShared(DIRTY, entries);
}

export function otherEdits(on, root, file) {
  const target = key(on, root, file);
  const entries = { ...shared(DIRTY) };
  let live, stale = false, found = false;
  for (const [id, e] of Object.entries(entries)) {
    if (e.tab && !(live ??= panes()).some(p => p.tab === e.tab && (!e.pane || e.pane === p.pane))) {
      delete entries[id];
      stale = true;
    } else if (e.file === target) found = true;
  }
  if (stale) setShared(DIRTY, entries);
  return found;
}

function versions(ed) {
  const target = key(ed.on, ed.root, ed.file);
  return Object.entries(shared(RECOVERY) ?? {}).flatMap(([id, name]) => {
    if (!/^draft-\d+-[a-z0-9]+\.json$/.test(name)) return [];
    let parts;
    try { parts = JSON.parse(id); } catch { return []; }
    if (!Array.isArray(parts) || typeof parts[3] !== 'string' || (parts[2] != null && typeof parts[2] !== 'string')) return [];
    const [dock, on, root, file] = parts;
    return key(on, root, file) === target ? [{ id, name, dock, time: Number(name.split('-')[1]) }] : [];
  }).sort((a, b) => b.time - a.time);
}

export async function keepDraft(ed) {
  const value = ed.code?.value() ?? ed.preparedText;
  const base = ed.rawText;
  if (ed.selectedDraft && ed.selectedDraft.value === value) return value;
  const stamp = uid();
  const id = JSON.stringify([ed.dockKey ?? null, ed.on, ed.root, ed.file, stamp]);
  const name = `draft-${stamp}.json`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/${name}`, JSON.stringify({ value, base }));
    setShared(RECOVERY, { ...shared(RECOVERY), [id]: name });
    return value;
  } catch (error) {
    notify({ title: tr("Could not store draft"), body: `${ed.file}: ${error}`, level: 'blocked' });
    throw error;
  }
}

export function clearDraft(ed) {
  const item = ed.selectedDraft;
  if (!item) return;
  ed.selectedDraft = null;
  const all = { ...shared(RECOVERY) };
  if (all[item.id] !== item.name) return;
  delete all[item.id];
  setShared(RECOVERY, all);
  unlink(`${dir}/${item.name}`).catch(e => notify({title: tr("Could not remove draft"), body: String(e), level: 'warning'}));
}

export async function recover(ed, disk) {
  if (ed.skipRecovery || ed.dirty) return null;
  const list = versions(ed);
  const item = ed.requestedDraft ?? (list.length === 1 && list[0].dock === ed.dockKey ? list[0] : null);
  const explicit = !!ed.requestedDraft;
  ed.requestedDraft = null;
  if (!item) return null;
  try {
    const draft = JSON.parse(await readFile(`${dir}/${item.name}`, 'utf8'));
    if (typeof draft.value !== 'string' || typeof draft.base !== 'string') throw new Error(tr("Invalid draft"));
    if (ed.closed || ed.dirty || (!explicit && draft.base !== disk)) return null;
    ed.selectedDraft = { ...item, value: draft.value, stale: draft.base !== disk };
    return draft;
  } catch (e) {
    notify({ title: tr("Unreadable draft retained; showing disk version"), body: String(e), level: 'warning' });
    return null;
  }
}

export function backupReload(ed, cx) {
  if (ed.saving || ed.backingUp || ed.loading) return;
  ed.backingUp = true;
  cx.spawn(async c => {
    try {
      const saved = await keepDraft(ed).catch(() => null);
      if (saved === null) return;
      if (ed.closed || saved !== (ed.code?.value() ?? ed.preparedText)) return;
      ed.skipRecovery = true;
      ed.selectedDraft = null;
      ed.dirty = ed.conflict = false;
      publishDirty(ed);
      ed.loadFile(c);
    } finally {
      ed.backingUp = false;
      if (!ed.closed) c.notify();
    }
  });
}

export function draftBar(ed, t) {
  const list = versions(ed);
  if (!list.length && !ed.conflict) return div().h(0);
  const action = (id, label, fn) => div().id(id).flex_none().px(7).py(4).rounded(4).cursor_pointer()
    .bg(t.selected).text_color(t.foreground).on_click((_e, c) => fn(c)).child(label);
  return h_flex().id('drafts').h(32).flex_none().gap(6).px(8).items_center().overflow_x_scrollbar().text_size(12)
    .child(div().flex_none().text_color(t.muted).child(ed.conflict ? tr("Disk version changed") : `${tr("Local drafts")} ${list.length}`))
    .when(!!ed.selectedDraft?.stale, row => row.child(action('accept-draft', tr("Old draft differs: confirm overwrite"), cx => ed.saveFile(cx, true))))
    .when(ed.dirty, row => row.child(action('keep-reload', tr("Back up draft and reload"), cx => backupReload(ed, cx))))
    .when(!ed.dirty && !ed.loading && !ed.saving, row => row.children(list.map((item, i) =>
      action(`draft-${i}`, `${tr("Restore")} ${new Date(item.time).toISOString().slice(5,19).replace('T',' ')} UTC #${i+1}`, cx => {
        ed.requestedDraft = item;
        ed.skipRecovery = false;
        ed.loadFile(cx);
      }))));
}
