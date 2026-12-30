import { appHome, exec } from 'herdr';
import { mkdir, readdir, rmdir, unlink, writeFile } from 'fs/promises';
import { python } from './reader-tools.js';

// A generation owns a flat, unique output directory. Never remove files under a running writer.
export class ReaderSession {
  constructor() {
    this.rel = `data/herdr-paperdock/sessions/pdf-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.dir = `${appHome()}/${this.rel}`.replaceAll('\\', '/');
    this.pending = new Set();
    this.ready = mkdir(this.dir, { recursive: true });
  }

  run(worker, args, timeout) {
    if (this.closed) throw new Error('Reader closed');
    const task = exec(python, ['-B', '-I', '-X', 'utf8', `${appHome()}/mods/herdr-paperdock/${worker}.py`, ...args], { timeout });
    this.pending.add(task);
    const release = () => this.pending.delete(task);
    task.then(release, release);
    return task;
  }

  async close() {
    this.closed = true;
    try {
      await this.ready;
      if (this.pending.size) {
        await writeFile(`${this.dir}/stop`, '1');
        await Promise.allSettled([...this.pending]);
      }
      await writeFile(`${this.dir}/owner.pid`, '0');
      const files = await readdir(this.dir);
      if (files.includes('writers')) await unlink(`${this.dir}/writers`);
      for (const name of files) {
        if (name !== 'writers' && name !== 'stop' && name !== 'owner.pid') await unlink(`${this.dir}/${name}`);
      }
      if (files.includes('stop')) await unlink(`${this.dir}/stop`);
      await unlink(`${this.dir}/owner.pid`);
      await rmdir(this.dir);
    } catch {
      // A locked file stays marked for the archive sweeper.
    }
  }
}
