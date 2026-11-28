// iOS approval entry-point regression. Atomic Engineering, 2026-10-31.
// Run: pnpm exec vitest run scripts/ios-approval-routing.test.mjs
import {readFileSync} from 'node:fs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('both shared answer overloads authenticate before sending or saving a standing grant',()=>{
 const source=read('ios/App/Session+ApprovalAnswers.swift');
 const routes=source.split('    func answer(').slice(1);
 assert.equal(routes.length,2);
 for(const route of routes){
  const gate=route.indexOf('guard await authorizeAnswer(choice) else { return false }');
  assert.ok(gate>=0 && gate<route.indexOf('return await sendAuthorizedAnswer'));
  const grant=route.indexOf('$0.alwaysAllow');
  if(grant>=0)assert.ok(gate<grant);
 }
 assert.match(source,/if OptionCard.isRefusal\(choice\) \{ return true \}/);
 assert.match(source,/private func sendAuthorizedAnswer/);
 // The work-mode confirm dialog authenticates its own non-answer action; no
 // other direct biometric call (an approval answer must route through the
 // shared overloads) and no direct standing grant may appear in ChatView.
 const chatView=read('ios/App/ChatView.swift');
 assert.deepEqual(chatView.match(/BiometricApproval\.authorize\([^)]*\)/g),['BiometricApproval.authorize(reason: "Confirm this bot\'s mode")']);
 assert.doesNotMatch(chatView,/session\.alwaysAllow/);
 assert.doesNotMatch(read('ios/App/Session.swift'),/func answer\(|func alwaysAllow\(/);
});
test('cancelled popup and question responses stay pending',()=>{
 assert.match(read('ios/Shared/BotActivity.swift'),/static let openAppWhenRun = true/);
 assert.match(read('ios/App/Island.swift'),/if sent \{ dismiss\(\) \}/);
 assert.match(read('ios/App/Cards/QuestionCardView.swift'),/if !didSend \{ sent = nil \}/);
});
