import { describe, expect, it } from 'vitest';
import { safeToOpen } from '../src/main/open-file.ts';

describe('ED-02: what the system may open by itself', () => {
  it.each(['a/README.md', 'a/src/App.TSX', 'a/.gitignore', 'a/workspace.yaml', 'a/logo.png'])('opens %s', (path) => expect(safeToOpen(path)).toBe(true));
  it.each(['a/build.js', 'a/x.bat', 'a/x.CMD', 'a/x.exe', 'a/x.vbs', 'a/x.py', 'a/x.ps1', 'a/x.lnk', 'a/x.html', 'a/Makefile', 'a/notes.txt.js', 'a/run.bat. '])('does not hand over %s', (path) => expect(safeToOpen(path)).toBe(false));
});
