// iOS goal-control and compact session-box regression. Atomic Engineering, 2026-12-23.
// Run: pnpm exec vitest run scripts/ios-mode-banner.test.mjs
import {readFileSync} from 'node:fs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('composer uses compact two-row layout with GoalControl and subtle Full-access cue', () => {
  const chat = read('ios/App/ChatView.swift');
  assert.doesNotMatch(chat, /SessionGodMode|sessionGodModeOn|composer-approval-mode|GOD MODE/);
  assert.match(chat, /GoalControl\(run: GoalRun\.open\(in: messages\)/);
  assert.match(chat, /draft = "\/goal " \+ draft/);
  assert.match(chat, /SessionFullAccessBadge\(workspaceOverride:/);
  assert.match(chat, /Menu\("Mode for this bot"\) \{ workModeMenu\(bot\) \}/);
  const goal = read('ios/App/GoalBar.swift');
  assert.doesNotMatch(goal, /GOD MODE|godMode/);
  assert.match(goal, /frame\(width: 44, height: 44\)/);
  assert.match(goal, /if run == nil \{ start\(\) \} else \{ showingDetails = true \}/);
  assert.match(goal, /Text\(run\.goal\)/);
  assert.match(goal, /struct SessionFullAccessBadge: View/);
  for (const command of ['/goal pause', '/goal resume', '/goal stop']) {
    assert.ok(goal.includes(command), `${command} remains available`);
  }
  assert.match(goal, /confirmationDialog\("Stop this goal\?"/);
});
