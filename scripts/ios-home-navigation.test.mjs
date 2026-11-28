// iOS Home navigation regression. Atomic Engineering, 2026-11-04.
// Run: pnpm exec vitest run scripts/ios-home-navigation.test.mjs
// Build 76 read the UIKit window (IslandGeometry.topInset) from RootView's body.
// On a real iPhone that froze Home's NavigationStack: taps appended to the path
// but no bot or Settings opened. The simulator does not reproduce it.
import {readFileSync} from 'node:fs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('RootView measures its top inset with SwiftUI, not the UIKit window',()=>{
 const source=read('ios/App/PhoneHomeView.swift').replace(/\/\/.*$/gm,'');
 assert.doesNotMatch(source,/IslandGeometry\.topInset|connectedScenes|keyWindow/);
 assert.match(source,/\.onGeometryChange\(for: CGFloat\.self\) \{ \$0\.safeAreaInsets\.top \} action: \{ topInset = \$0 \}/);
});
