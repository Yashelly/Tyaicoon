import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';

// No symbolic link is tracked: a worktree's game/node_modules symlink to another checkout reached the integration
// branch once (2026-12-11) and `git archive` exported it. node_modules is ignored as a file or a directory.
test('the repository tracks no symbolic links', () => {
  let listing;
  try { listing = execFileSync('git', ['ls-files', '-s'], {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024}); }
  catch { return; }  // not a git checkout (an exported tree): nothing to check
  const links = listing.split('\n').filter(line => line.startsWith('120000 ')).map(line => line.split('\t')[1]);
  assert.deepEqual(links, []);
});
