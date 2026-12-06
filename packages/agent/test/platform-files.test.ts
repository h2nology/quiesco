import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC = path.join(import.meta.dirname, '..', 'src');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

describe('platform files (the agent ships its TypeScript source)', () => {
  it('a .native / .ios / .android file never imports its own base name: with moduleSuffixes it resolves to itself (TS2303)', () => {
    const offenders: string[] = [];
    for (const f of files(SRC)) {
      const m = /^(.*)\.(native|ios|android)\.tsx?$/.exec(path.basename(f));
      if (m === null) continue;
      const self = new RegExp(`from '\\./${m[1]}'`);
      if (self.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(SRC, f));
    }
    expect(offenders).toEqual([]);
  });
});
