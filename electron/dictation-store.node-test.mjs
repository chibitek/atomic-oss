// Atomic preference preservation regression check. Atomic Engineering, 2026-10-29.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readDictationSettings, saveDictationSettings } from './dictation-store.mjs';

test('relaunch, update, corruption and downgrade preserve saved dictation choices', () => {
  const root = mkdtempSync(join(tmpdir(), 'atomic-prefs-'));
  const file = join(root, 'dictation.json');
  try {
    for (const platform of ['darwin', 'win32']) {
      const settings = { enabled: true, trigger: 'chord', shortcut: 'Alt+D', shortcutChosen: true,
        autoCorrect: false, vocabulary: ['Chibitek'], futurePreference: 'keep' };
      writeFileSync(file, JSON.stringify(settings));
      const loaded = readDictationSettings(file, platform);
      assert.equal(loaded.enabled, true);
      assert.equal(loaded.shortcut, 'Alt+D');
      saveDictationSettings(file, loaded);
      assert.deepEqual(readDictationSettings(file, platform), loaded);
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).futurePreference, 'keep');
      writeFileSync(file, '{interrupted');
      assert.deepEqual(readDictationSettings(file, platform), loaded);
      saveDictationSettings(file, loaded);
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).futurePreference, 'keep');
      rmSync(file); // Last-good copy also survives a missing primary file.
      assert.deepEqual(readDictationSettings(file, platform), loaded);
      rmSync(`${file}.bak`);
    }
    writeFileSync(file, '{unreadable');
    assert.throws(() => saveDictationSettings(file, { enabled: false }), /left untouched/);
    assert.equal(readFileSync(file, 'utf8'), '{unreadable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
