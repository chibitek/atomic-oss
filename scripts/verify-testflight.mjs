// verify-testflight: Atomic Engineering, 2026-10-16.
// Read-only Apple release verification. Source the protected ASC environment,
// then: node scripts/verify-testflight.mjs BUILD_ID BUNDLE_ID GROUP_NAME
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function token() {
  const env = process.env;
  for (const key of ['APP_STORE_CONNECT_API_KEY_ID', 'APP_STORE_CONNECT_API_KEY_ISSUER_ID', 'APP_STORE_CONNECT_API_KEY_PATH']) {
    if (!env[key]) throw new Error(`Missing ${key}`);
  }
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const message = encode({ alg: 'ES256', kid: env.APP_STORE_CONNECT_API_KEY_ID, typ: 'JWT' }) + '.' +
    encode({ iss: env.APP_STORE_CONNECT_API_KEY_ISSUER_ID, iat: now, exp: now + 300, aud: 'appstoreconnect-v1' });
  return message + '.' + sign('sha256', Buffer.from(message), {
    key: createPrivateKey(readFileSync(env.APP_STORE_CONNECT_API_KEY_PATH)), dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
}

export function retryable(status, code) {
  return [408, 429, 500, 502, 503, 504].includes(Number(status)) ||
    (Number(status) === 0 && [7, 18, 28, 52, 56].includes(code));
}

async function get(path) {
  for (let attempt = 0; ; attempt++) {
    try { return await getOnce(path); }
    catch (error) {
      if (!error.retryable || attempt === 3) throw error;
      console.error(`Retrying Apple read (${attempt + 1}/3): ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
}

async function getOnce(path) {
  // Only temporary HTTP failures/timeouts are retried, not authorization errors.
  // No redirects; the bearer token travels over stdin, never process arguments.
  const bearer = token();
  return new Promise((resolve, reject) => {
    const child = spawn('curl', ['--disable', '--silent', '--http1.1', '--fail-with-body',
      '--connect-timeout', '10', '--max-time', '45', '--max-filesize', '2097152', '--config', '-', '--write-out', '\n%{http_code}',
      'https://api.appstoreconnect.apple.com/v1/' + path], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => child.kill(), 50_000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => { clearTimeout(timer); reject(new Error('Unable to start curl')); });
    child.once('close', code => {
      clearTimeout(timer);
      const separator = output.lastIndexOf('\n');
      const status = output.slice(separator + 1);
      if (code !== 0 || status !== '200') {
        const error = new Error(`Apple GET failed: HTTP ${/^\d{3}$/.test(status) ? status : 'unknown'}, curl ${code}`);
        error.retryable = retryable(status, code);
        reject(error);
        return;
      }
      try { resolve(JSON.parse(output.slice(0, separator))); }
      catch { reject(new Error('Apple returned invalid JSON')); }
    });
    child.stdin.end(`header = "Authorization: Bearer ${bearer}"\n`);
  });
}

export function summarize(document, detail, expected) {
  const build = document.data;
  const included = document.included ?? [];
  const appId = build?.relationships?.app?.data?.id;
  const app = included.find(x => x.type === 'apps' && x.id === appId);
  if (build?.type !== 'builds' || build.id !== expected.buildId || app?.attributes?.bundleId !== expected.bundleId) {
    throw new Error('Apple response does not match the requested build and app');
  }
  const groupIds = new Set((build.relationships?.betaGroups?.data ?? []).map(x => x.id));
  const group = included.find(x => x.type === 'betaGroups' && groupIds.has(x.id) &&
    x.attributes?.name === expected.groupName && x.attributes.isInternalGroup === true);
  const detailId = build.relationships?.buildBetaDetail?.data?.id;
  const beta = detail?.data ?? included.find(x => x.type === 'buildBetaDetails' && x.id === detailId);
  const attributes = build.attributes ?? {};
  const verified = attributes.processingState === 'VALID' && attributes.expired === false &&
    !!group && beta?.type === 'buildBetaDetails' && beta.attributes?.internalBuildState === 'IN_BETA_TESTING';
  return { verifiedAt: new Date().toISOString(), verified, buildId: build.id,
    version: attributes.version, bundleId: app.attributes.bundleId,
    processingState: attributes.processingState, expired: attributes.expired,
    internalBuildState: beta?.attributes?.internalBuildState ?? null,
    groupName: expected.groupName, groupMembershipVerified: !!group };
}

async function main() {
  const [buildId, bundleId, groupName] = process.argv.slice(2);
  if (!/^[a-f\d-]{36}$/i.test(buildId ?? '') || !bundleId || !groupName) {
    throw new Error('Usage: verify-testflight.mjs BUILD_ID BUNDLE_ID GROUP_NAME');
  }
  const document = await get(`builds/${buildId}?include=buildBetaDetail,betaGroups`);
  const app = await get(`builds/${buildId}/app`);
  document.included = [...(document.included ?? []), app.data];
  document.data.relationships.app.data = { type: 'apps', id: app.data.id };
  // Apple may omit this included resource even when the dedicated read succeeds.
  const detail = document.included?.some(x => x.type === 'buildBetaDetails') ? null :
    await get(`builds/${buildId}/buildBetaDetail`);
  const result = summarize(document, detail, { buildId, bundleId, groupName });
  console.log(JSON.stringify(result, null, 2));
  if (!result.verified) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
