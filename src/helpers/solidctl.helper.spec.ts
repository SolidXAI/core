import * as fs from 'fs';
import * as path from 'path';
import { SOLIDCTL_PACKAGE } from './solidctl.helper';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('SOLIDCTL_PACKAGE', () => {
  it('pins an exact version, not an npm tag like latest', () => {
    expect(SOLIDCTL_PACKAGE).toMatch(/^@solidxai\/solidctl@\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
  });

  it('is the only place in core that names a solidctl version', () => {
    const srcRoot = path.join(__dirname, '..');
    const helper = path.join(__dirname, 'solidctl.helper.ts');
    const offenders = sourceFiles(srcRoot).filter(
      (file) => file !== helper && fs.readFileSync(file, 'utf8').includes('@solidxai/solidctl@'),
    );
    expect(offenders).toEqual([]);
  });
});
