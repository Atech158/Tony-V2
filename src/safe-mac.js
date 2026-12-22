import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import apps from './safe-mac-apps.json' with { type: 'json' };

export function safeMacApp(text) {
  if (typeof text !== 'string' || /[\x00-\x1f\x7f]/.test(text)) return null;
  const match = /^open (?:the )?([a-z ]+?)(?: app)?[.!]?$/i.exec(text.trim());
  const name = match?.[1].toLowerCase();
  return name && Object.hasOwn(apps, name) ? apps[name] : null;
}

export async function openMacApp(bundle) {
  await promisify(execFile)('/usr/bin/open', ['-b', bundle], { timeout: 5000 });
}
