import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export function privatePath(path: string, directory = false) {
  const info = lstatSync(path);
  if (!isAbsolute(path) || realpathSync(path) !== path || info.uid !== process.getuid?.() || (info.mode & 0o077)
    || (directory ? !info.isDirectory() : (!info.isFile() || info.nlink !== 1 || info.size > 262144))) {
    throw new Error('Expected private owner-controlled directory or file');
  }
  return path;
}
