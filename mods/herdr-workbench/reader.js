import { props } from 'herdr';
import Viewer from './viewer-core.js';
import { routeDock } from './dock.js';
export { readerViews } from './viewer-core.js';

export default class EmbeddedReader extends Viewer {
  openChoice(path, cx) {
    const full = path.replaceAll('\\', '/');
    const at = full.lastIndexOf('/');
    if (!/\.(pdf|docx?|pptx?)$/i.test(full)) return super.openChoice(path, cx);
    routeDock({ folder: full.slice(0, at), file: full.slice(at + 1), on: null, permanent: true },
      props()?.dock?.key?.endsWith(':down') ? 'down' : 'right');
  }
}
