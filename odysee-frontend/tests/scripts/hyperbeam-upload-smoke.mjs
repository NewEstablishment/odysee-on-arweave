import { writeChannel, writeMessage } from './stock-writes.mjs';
import { referenceInitMessage } from '../../ui/util/nativeReferences.ts';
import { nativeUploadItem } from '../../ui/util/nativeUploads.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const baseUrl = String(process.env.HYPERBEAM_BASE_URL || 'http://127.0.0.1:18801').replace(/\/+$/, '');
const chromiumPath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || firstExisting(['/usr/bin/chromium', '/usr/bin/brave']);
const writeJson = writeMessage.bind(null, baseUrl);
const name = `hb-smoke-${Date.now()}`;
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#111827"/><circle cx="64" cy="60" r="32" fill="#22c55e"/><text x="112" y="68" font-family="Arial" font-size="22" fill="white">HB upload</text></svg>';

const profile = await writeChannel(baseUrl, name);
assert.ok(profile.cookie, 'the profile write must mint an identity cookie');

const { id: dataId } = await writeJson(new Blob([svg], { type: 'image/svg+xml' }), profile.cookie);
assert.match(dataId, /^[0-9A-Za-z_-]{43}$/);

const readUrl = `${baseUrl}/${dataId}`;
const readResponse = await fetch(readUrl);
const readBody = await readResponse.text();
const readType = readResponse.headers.get('content-type') || '';
assert.equal(readResponse.ok, true);
assert.equal(readBody, svg);

const index = await writeJson(
  nativeUploadItem(
    {
      name,
      filename: `${name}.svg`,
      media_type: 'image/svg+xml',
      size: Buffer.byteLength(svg),
      channel_id: profile.id,
      channel_name: name,
    },
    { data_id: dataId, streaming_url: `/~cache@1.0/read/body?read=${dataId}` },
    { title: 'HB Smoke' }
  ),
  profile.cookie
);
const reference = await writeJson(referenceInitMessage(index.id, Date.now()), profile.cookie);

const exactIndex = await fetch(`${baseUrl}/${index.id}?accept-bundle=true`, {
  headers: { accept: 'application/json' },
});
const exactText = await exactIndex.text();
assert.equal(exactIndex.ok, true, `index read failed: ${exactIndex.status} ${exactText.slice(0, 500)}`);
const exactMessage = JSON.parse(exactText);
assert.equal(exactMessage.type, 'image');
assert.equal(exactMessage['data-id'], dataId);

async function discover(selectors) {
  const response = await fetch(`${baseUrl}/~query@1.0/only`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      ...selectors,
      only: Object.keys(selectors),
      return: 'paths',
      'cache-control': ['no-store', 'no-cache'],
    }),
  });
  const text = await response.text();
  assert.equal(response.ok, true, `query failed: ${response.status} ${text.slice(0, 500)}`);
  return { status: response.status, text };
}
const queryResponse = await discover({ type: 'image', name });
assert.ok(queryResponse.text.includes(index.id), 'the upload item must be discoverable by type and name');
const pointer = await discover({ 'reference-value': index.id });
assert.ok(pointer.text.includes(reference.id), 'the upload reference must be discoverable by its value');

let render = { skipped: true, reason: 'no chromium executable found' };
if (chromiumPath) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromiumPath,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 220 } });
  const response = await page.goto(readUrl, { waitUntil: 'load', timeout: 10000 });
  const svgCount = await page.locator('svg').count();
  const screenshotPath = process.env.SCREENSHOT_PATH || '/tmp/odysee-hb-upload-smoke.png';
  const screenshot = await page.screenshot({ path: screenshotPath, fullPage: false });
  await browser.close();

  assert.equal(response.status(), 200);
  assert.ok(svgCount >= 1);
  assert.ok(screenshot.length >= 1000);
  render = { skipped: false, status: response.status(), svgCount, screenshotBytes: screenshot.length, screenshotPath };
}

console.log(
  JSON.stringify(
    {
      profileId: profile.id,
      dataId,
      indexId: index.id,
      referenceId: reference.id,
      readback: { status: readResponse.status, contentType: readType, bytes: readBody.length },
      query: { status: queryResponse.status, discovered: true },
      render,
    },
    null,
    2
  )
);

function firstExisting(paths) {
  return paths.find((path) => fs.existsSync(path)) || '';
}
