// Guards against text corruption: every project text file must be valid UTF-8,
// must not contain the Unicode replacement character, and must not contain the
// "mojibake" pair that appears when UTF-8 punctuation is decoded as Windows-1252.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Built from code points so this test file does not contain the bad sequences itself.
const REPLACEMENT_CHAR = String.fromCodePoint(0xfffd);
const MOJIBAKE = String.fromCodePoint(0x00e2, 0x20ac);

/** Collect all files below a directory (empty list if it does not exist). */
function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const files = [
  ...walk(path.join(root, 'src')),
  ...walk(path.join(root, 'tests')),
  ...walk(path.join(root, 'resources')),
  path.join(root, 'README.md'),
  path.join(root, 'manifest.yml')
];

for (const file of files) {
  const name = path.relative(root, file).replaceAll('\\', '/');
  test(`${name} is clean UTF-8`, () => {
    const bytes = fs.readFileSync(file);
    // fatal: true makes the decoder throw on any invalid UTF-8 byte sequence.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert.ok(!text.includes(REPLACEMENT_CHAR), 'contains U+FFFD');
    assert.ok(!text.includes(MOJIBAKE), 'contains mojibake (U+00E2 U+20AC)');
  });
}
