import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import apps from './safe-mac-apps.json' with { type: 'json' };
import folders from './safe-mac-folders.json' with { type: 'json' };

export function safeMacApp(text) {
  if (typeof text !== 'string' || /[\x00-\x1f\x7f]/.test(text)) return null;
  const match = /^open (?:the )?([a-z ]+?)(?: app)?[.!]?$/i.exec(text.trim());
  const name = match?.[1].toLowerCase();
  return name && Object.hasOwn(apps, name) ? apps[name] : null;
}

export function safeMacOpen(text) {
  const bundle = safeMacApp(text);
  if (bundle) return { bundle };
  if (typeof text !== 'string' || /[\x00-\x1f\x7f]/.test(text)) return null;
  const match = /^(?:open|show) (?:the )?(desktop|documents|downloads)(?: folder)?(?: in finder)?[.!]?$/i.exec(text.trim());
  return match ? { bundle: apps.finder, folder: folders[match[1].toLowerCase()] } : null;
}

export async function openMacTarget({ bundle, folder }) {
  const args = ['-b', bundle];
  if (folder) {
    const path = join(homedir(), folder);
    if (!(await stat(path)).isDirectory()) throw new Error('The Finder folder is unavailable.');
    args.push(path);
  }
  await promisify(execFile)('/usr/bin/open', args, { timeout: 5000 });
}
