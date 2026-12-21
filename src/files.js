import { lstat, mkdir, open, readFile, realpath, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const limit = 256 * 1024;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export async function projectFiles(folder, historyDirectory) {
  if (!folder) return null;
  const root = await realpath(folder);
  const journal = resolve(historyDirectory);
  const inside = path => {
    const rel = relative(root, path);
    return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
  };
  await mkdir(journal, { recursive: true, mode: 0o700 });
  let queue = Promise.resolve();

  function serialize(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }

  async function read(path) {
    if (typeof path !== 'string' || isAbsolute(path) || path.includes('\\') ||
        path.split('/').some(part => !part || part.startsWith('.'))) {
      throw fail('Enter a relative path to a visible project file.');
    }
    const file = resolve(root, path);
    const parent = await realpath(dirname(file));
    if ((!inside(parent) && parent !== root) || parent !== dirname(file) || file === journal || file.startsWith(journal + sep)) {
      throw fail('The file must stay inside the approved project.', 403);
    }
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw fail('Only regular text files up to 256 KiB can be edited.');
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const data = buffer.subarray(0, bytesRead);
      if (bytesRead > limit || data.includes(0)) throw fail('Only regular text files up to 256 KiB can be edited.');
      let content;
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
      catch { throw fail('Only UTF-8 text files can be edited.'); }
      return { file, content, mode: info.mode & 0o777 };
    } finally { await handle.close(); }
  }

  async function replace(original, content) {
    const temp = join(dirname(original.file), '.jarvis-' + crypto.randomUUID());
    try {
      await writeFile(temp, content, { flag: 'wx', mode: original.mode });
      await rename(temp, original.file);
    } finally { await rm(temp, { force: true }); }
  }

  async function save(path, expected, content, undoOf = null) {
    if (typeof expected !== 'string' || typeof content !== 'string' || Buffer.byteLength(content) > limit || content.includes('\0')) {
      throw fail('Provide UTF-8 text up to 256 KiB.');
    }
    const original = await read(path);
    if (original.content !== expected) throw fail('This file has changed. Reopen it before editing or undoing.', 409);
    if (content === expected) return { unchanged: true };
    const record = { id: crypto.randomUUID(), root, path, before: expected, after: content, timestamp: new Date().toISOString(), undoOf };
    const log = join(journal, record.id + '.json');
    await writeFile(log, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    try { await replace(original, content); }
    catch (error) { await rm(log, { force: true }); throw error; }
    return { id: record.id };
  }

  async function history() {
    const records = await Promise.all((await readdir(journal)).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))
      .map(async name => JSON.parse(await readFile(join(journal, name), 'utf8'))));
    return records.filter(entry => entry.root === root).sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .map(({ id, path, timestamp, undoOf }) => ({ id, path, timestamp, undoOf }));
  }

  return {
    read: async path => ({ path, content: (await read(path)).content }),
    save: (path, expected, content) => serialize(() => save(path, expected, content)),
    history: () => serialize(history),
    undo: id => serialize(async () => {
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw fail('Invalid edit ID.');
      const edit = JSON.parse(await readFile(join(journal, id + '.json'), 'utf8'));
      if (edit.root !== root || edit.undoOf || (await history()).some(entry => entry.undoOf === id)) {
        throw fail('This edit cannot be undone.', 409);
      }
      return save(edit.path, edit.after, edit.before, id);
    })
  };
}
