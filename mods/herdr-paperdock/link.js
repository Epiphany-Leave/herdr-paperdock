import { focused } from 'herdr';
import { routeDock } from './dock.js';
import { independent } from './reader-tabs.js';

export function handleLink(click) {
  if (click?.link?.kind !== 'file' || click.source?.machine || !click.link.path) return 'pass';
  const path = click.link.path.replaceAll('\\', '/');
  const at = path.lastIndexOf('/');
  if (at < 0 || (click.source?.tab && click.source.tab !== focused()?.tab)) return 'pass';
  const opened = routeDock({folder: path.slice(0, at), file: path.slice(at + 1), permanent: true, on: null});
  return opened || independent(path) ? 'handled' : 'pass';
}
