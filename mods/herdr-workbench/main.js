import { View } from 'gpui-kit';
import { props } from 'herdr';
import Editor from './editor.js';
import Viewer from './viewer-core.js';

// The application root owns close(), including the asynchronous draft flush.
export default class Workbench extends View {
  init(initial, cx) {
    const p = props() ?? {};
    const reader = p.reader || (!p.on && !p.folder && /\.(pdf|docx?|pptx?)$/i.test(p.file ?? ''));
    this.screen = reader ? new Viewer(p) : new Editor(p);
    this.screen.init(initial, cx);
  }
  render(cx) { return this.screen.render(cx); }
  close(cx) { return this.screen.close(cx); }
}
