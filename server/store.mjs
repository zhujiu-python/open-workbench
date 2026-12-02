import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const emptyState = () => ({ version: 1, revision: 0, projects: [], accounts: [], prompts: [], tasks: [], assets: [], providers: [], settings: { concurrency: 1 } });

export class Store {
  constructor(directory) { this.directory = path.resolve(directory); this.file = path.join(this.directory, 'workbench.json'); this.chain = Promise.resolve(); }
  async initialize() {
    await mkdir(this.directory, { recursive: true });
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8'));
      if (this.state.version !== 1 || !['projects', 'accounts', 'prompts', 'tasks', 'assets', 'providers'].every(k => Array.isArray(this.state[k]))) throw new Error('不支持或损坏的数据文件，请从备份恢复。');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`无法读取工作台数据：${error.message}`);
      this.state = emptyState();
    }
    await this.update(state => {
      for (const task of state.tasks) if (['running', 'queued'].includes(task.status)) { task.status = 'failed'; task.error = '上次运行被中断，请确认平台结果后重试。'; task.updatedAt = new Date().toISOString(); }
    });
    return this;
  }
  snapshot() { return structuredClone(this.state); }
  update(change) {
    const run = this.chain.then(async () => {
      const next = this.snapshot();
      const result = await change(next);
      next.revision += 1;
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
      await rename(temporary, this.file);
      this.state = next;
      return structuredClone(result);
    });
    this.chain = run.catch(() => {});
    return run;
  }
}
