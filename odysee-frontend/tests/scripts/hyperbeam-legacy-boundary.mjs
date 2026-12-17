import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  hyperbeamLegacyFetchBases,
  hyperbeamLegacyRealtimeBlocked,
  hyperbeamLegacyUrlBlocked,
  hyperbeamSdkMethodBlocked,
  legacyMigrationRequest,
  legacyOnlySdkMethod,
} from '../../ui/util/hyperbeamLegacyBoundary.ts';

assert.equal(hyperbeamSdkMethodBlocked('channel_sign', true), true);
assert.equal(hyperbeamSdkMethodBlocked('channel_sign', false), false);
assert.equal(hyperbeamSdkMethodBlocked('resolve', true), false);
assert.equal(hyperbeamSdkMethodBlocked('wallet_balance', true), true);
assert.equal(legacyOnlySdkMethod('wallet_balance'), true);
assert.equal(hyperbeamLegacyRealtimeBlocked(true), true);
assert.equal(hyperbeamLegacyRealtimeBlocked(false), false);

const proxy = 'https://api.na-backend.odysee.com/api/v1/proxy';
const mainProxy = '/api/proxy';
const productionBases = hyperbeamLegacyFetchBases({
  lbryApiUrl: 'https://api.odysee.com',
  proxyUrl: mainProxy,
  proxyUrlNoCf: proxy,
  recsysFypEndpoint: 'https://fyp.example',
});
assert.equal(productionBases.includes(mainProxy), true, 'the production boundary must include the primary SDK proxy');
assert.equal(hyperbeamLegacyUrlBlocked(`${proxy}?m=channel_sign`, productionBases, true), true);
assert.equal(hyperbeamLegacyUrlBlocked(`${mainProxy}?m=wallet_balance`, productionBases, true), true);
assert.equal(hyperbeamLegacyUrlBlocked(`${proxy}?m=channel_sign`, productionBases, false), false);
assert.equal(hyperbeamLegacyUrlBlocked('http://127.0.0.1:18801/message', productionBases, true), false);

// The migration's two legacy calls pass the guard; nothing else does.
const migration = { lbryApiUrl: 'https://api.odysee.com', proxyUrl: mainProxy };
assert.equal(legacyMigrationRequest('https://api.odysee.com/sync/get', 'POST', migration), true);
assert.equal(legacyMigrationRequest(`${mainProxy}?m=channel_list`, 'post', migration), true);
for (const [url, method] of [
  ['https://api.odysee.com/sync/get', 'GET'],
  ['https://api.odysee.com/sync/set', 'POST'],
  ['https://api.odysee.com/sync/get?auth_token=x', 'POST'],
  ['https://api.odysee.com/sync/get/', 'POST'],
  ['https://api.odysee.com/user/me', 'POST'],
  [`${mainProxy}?m=channel_sign`, 'POST'],
  [`${mainProxy}?m=channel_list&x=1`, 'POST'],
  [`${proxy}?m=channel_list`, 'POST'],
]) {
  assert.equal(legacyMigrationRequest(url, method, migration), false, `${method} ${url}`);
}
assert.equal(legacyMigrationRequest('/sync/get', 'POST', { lbryApiUrl: '', proxyUrl: '' }), false);
assert.equal(legacyMigrationRequest('?m=channel_list', 'POST', { lbryApiUrl: '', proxyUrl: '' }), false);

const fetchGuardSource = await readFile(new URL('../../ui/util/hyperbeamFetchGuard.ts', import.meta.url), 'utf8');
assert.match(
  fetchGuardSource,
  /proxyUrl:\s*PROXY_URL/,
  'the installed browser guard must pass the primary SDK proxy config into the shared boundary list'
);
assert.match(
  fetchGuardSource,
  /^if \(typeof window !== 'undefined' && typeof window\.fetch === 'function'\) \{$/m,
  'the guard must install on every page: a page always has a node'
);
assert.match(
  fetchGuardSource,
  /!legacyMigrationRequest\(url, method, \{ lbryApiUrl: LBRY_API_URL, proxyUrl: PROXY_URL \}\)/,
  'the guard lets through only the migration calls'
);

const routerSource = await readFile(new URL('../../ui/component/router/view.tsx', import.meta.url), 'utf8');
assert.match(
  routerSource,
  /<Route path=\{`\/\$\/\$\{PAGES\.DISCOVER\}`\} element=\{renderLegacyPage\(DiscoverPage\)\} \/>/,
  'the bare discover route must remain available for existing links and query parameters'
);
assert.doesNotMatch(
  routerSource,
  /\(tagParams \|\| isGlobalMod\).*PAGES\.DISCOVER/,
  'the bare discover route must not depend on a tag or moderator state'
);

const degradedPerformanceSource = await readFile(
  new URL('../../web/effects/use-degraded-performance.ts', import.meta.url),
  'utf8'
);
assert.match(
  degradedPerformanceSource,
  /if \(hyperbeamNodeEnabled\(\)\) return;/,
  'HyperBEAM sessions must not call the legacy API status endpoint'
);

const wallpaperSource = await readFile(new URL('../../ui/component/wallpaper/view.tsx', import.meta.url), 'utf8');
assert.doesNotMatch(
  wallpaperSource,
  /thumbnails\.odycdn\.com/,
  'the normal page wallpaper must not load through the legacy thumbnail optimizer'
);

console.log('HyperBEAM legacy boundary tests passed');
