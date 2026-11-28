// Run after XcodeGen; optionally supply a signed .app to verify its entitlements too.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const source = readFileSync('ios/AppShared/OpenMausSharedConfiguration.swift', 'utf8');
const legacyID = source.match(/legacyAppBundleIdentifier = "([^"]+)"/)?.[1];
assert.ok(legacyID, 'Missing migration bundle identifier');
const entitlements = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', 'ios/App/Atomic.entitlements'], { encoding: 'utf8' }));
assert.ok(entitlements['keychain-access-groups'].includes('$(AppIdentifierPrefix)' + legacyID),
  'Legacy lookup must use an entitled group; an absent account otherwise throws instead of returning nil');
if (process.argv[2]) {
  const plist = execFileSync('codesign', ['-d', '--entitlements', ':-', process.argv[2]], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const signed = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: plist, encoding: 'utf8' }));
  assert.ok(signed['keychain-access-groups'].some(group => group.endsWith('.' + legacyID)), 'Signed app cannot read migration group');
}
console.log('iOS Keychain migration group is entitled');
