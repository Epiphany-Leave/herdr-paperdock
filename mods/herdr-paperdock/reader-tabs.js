import { shared, setShared, run, panes, spaces } from 'herdr';
const KEY = 'herdr-paperdock.documents.tabs';
const key = (space, file) => `${space}:${file.replaceAll('\\','/').toLowerCase()}`;

export function independent(file) {
  const space = spaces().find(s => s.active);
  if (!space) return false;
  const tabs = { ...shared(KEY) };
  const id = key(space.id, file);
  const entry = tabs[id];
  if (entry?.tab && space.tabs.some(t => t.id === entry.tab && !t.settled) &&
      panes().some(p => p.pane === entry.pane && p.tab === entry.tab && p.mod === 'herdr-paperdock')) {
    run('tab.select', { id: entry.tab });
    run('pane.focus', { pane: entry.pane });
    return true;
  }
  if (entry?.pending && Date.now() - entry.pending < 1500) return true;
  tabs[id] = { pending: Date.now() };
  setShared(KEY, tabs);
  run('tab.new', { name: file.split(/[\\/]/).pop(), space: space.id, mod: 'herdr-paperdock',
    props: { file, reader: true, independent: true, readerSpace: space.id, priorTabs: space.tabs.map(t => t.id) } });
  return true;
}

export function register(view, file) {
  const tabs = { ...shared(KEY) };
  if (view.registration && tabs[view.registration]?.pane === view.owner?.pane) delete tabs[view.registration];
  if (file) {
    const { readerSpace, priorTabs = [], pane } = view.launch;
    const space = spaces().find(s => readerSpace ? s.id === readerSpace : s.active);
    if (!space) return;
    const candidates = panes().filter(p => p.mod === 'herdr-paperdock' && !priorTabs.includes(p.tab) &&
      space.tabs.some(t => t.id === p.tab && !t.settled && t.name === file.split(/[\\/]/).pop()));
    const owner = view.owner ?? candidates.find(p => p.pane === pane) ??
      (candidates.length === 1 ? candidates[0] : null);
    if (!owner) return;
    view.owner = { tab: owner.tab, pane: owner.pane };
    view.registration = key(space.id, file);
    tabs[view.registration] = view.owner;
  }
  setShared(KEY, tabs);
}
