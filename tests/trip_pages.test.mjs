import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');

// The Shanghai on-site itinerary page was archived on 2026-12-08 (archive/2026/trip_2026_dec_china/).
// An archived page is a frozen copy, so the checks of its layout, data and phrases left this file with it.
// The other trip page of that month, a plan that is no longer current, was taken out of the tree on the
// same day together with the template and the build script that generated it. No trip page is live now.
// What stays here: the archived copy stands on its own files, and the worker at the old Shanghai address
// only removes itself.
const ARCHIVED_SHANGHAI = 'archive/2026/trip_2026_dec_china';

test('no live trip page is left: the generated page, its template and its build script are gone', () => {
  const left = fs.readdirSync(ROOT).filter((name) => name.startsWith('trip_'));
  assert.deepEqual(left, ['trip_2026_dec_china.sw.js'], 'only the worker at the old Shanghai address stays in the root');
  for (const name of ['scripts/build_trip_pages.mjs', 'scripts/trip_page.template.html']) {
    assert.equal(fs.existsSync(path.join(ROOT, name)), false, `${name} generated a page that is gone`);
  }
});

test('archived Shanghai page: own copy of every file, no worker, saved state key kept', () => {
  const html = read(`${ARCHIVED_SHANGHAI}/index.html`);
  const field = read(`${ARCHIVED_SHANGHAI}/trip_2026_dec_china.field.js`);
  // It links to no page outside its folder except the page list.
  const links = Array.from(html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g), (m) => m[1]).filter((href) => !href.startsWith('#') && !/^[a-z][a-z0-9+.-]*:/i.test(href));
  assert.deepEqual([...new Set(links)], ['../../../index.html']);
  // Scripts and stylesheets are loaded from the folder itself, including a copy of the sheet it shared with the other trip page.
  const loaded = Array.from(html.matchAll(/(?:src|href)="([^":?#]+\.(?:js|css))(?:\?[^"]*)?"/g), (m) => m[1]);
  assert.deepEqual([...new Set(loaded)].sort(), [
    'trip_2026_dec.styles.css',
    'trip_2026_dec_china.data.js',
    'trip_2026_dec_china.field.js',
    'trip_2026_dec_china.styles.css',
  ]);
  for (const file of loaded) assert.ok(fs.existsSync(path.join(ROOT, ARCHIVED_SHANGHAI, file)), `Missing file ${file}`);
  // The copy registers no service worker.
  assert.equal(/serviceWorker|\.register\(/.test(field), false, 'archived copy must not register a worker');
  // Spending and notes typed during the trip are kept in the browser under the same key.
  assert.ok(field.includes('const FIELD_KEY = "trip_2026_dec_china.field.v1";'));
  // The data still loads and holds the five days.
  const sandbox = { window: {} };
  vm.runInNewContext(read(`${ARCHIVED_SHANGHAI}/trip_2026_dec_china.data.js`), sandbox, { filename: 'trip_2026_dec_china.data.js' });
  assert.deepEqual(
    Array.from(sandbox.window.SHANGHAI_TRIP.itinerary, (d) => d.date),
    ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'],
  );
});

// Runs the worker file with stand-ins for the worker globals and returns what it did.
async function runOldAddressWorker({ cacheNames, clientUrls }) {
  const listeners = {};
  const log = { skipWaiting: 0, deleted: [], unregistered: 0, navigated: [], order: [] };
  const sandbox = {
    self: {
      addEventListener: (type, handler) => { listeners[type] = handler; },
      skipWaiting: () => { log.skipWaiting += 1; return Promise.resolve(); },
      registration: {
        unregister: async () => { log.unregistered += 1; log.order.push('unregister'); return true; },
      },
      clients: {
        matchAll: async (options) => {
          log.matchAllOptions = options;
          return clientUrls.map((url) => ({
            url,
            navigate: async (to) => { log.navigated.push(to); log.order.push('navigate'); },
          }));
        },
      },
    },
    caches: {
      keys: async () => [...cacheNames],
      delete: async (name) => { log.deleted.push(name); log.order.push('delete'); return true; },
    },
  };
  vm.runInNewContext(read('trip_2026_dec_china.sw.js'), sandbox, { filename: 'trip_2026_dec_china.sw.js' });
  listeners.install({ waitUntil() {} });
  let done;
  listeners.activate({ waitUntil: (promise) => { done = promise; } });
  await done;
  return { listeners, log };
}

test('worker at the old Shanghai address removes itself: caches, registration, then a reload of its tabs', async () => {
  const sw = read('trip_2026_dec_china.sw.js');
  // The file must stay at the address the old page registered it from.
  assert.ok(fs.existsSync(path.join(ROOT, 'trip_2026_dec_china.sw.js')));
  const { listeners, log } = await runOldAddressWorker({
    cacheNames: ['trip-china-v1', 'trip-china-v2', 'garmin-weight-shell-v3', 'other'],
    clientUrls: ['https://example.test/trip_2026_dec_china.html', 'https://example.test/trip_2026_dec_china.html?x=1#notes'],
  });
  // It takes over without waiting for the old worker's tabs to close.
  assert.equal(log.skipWaiting, 1);
  // Only this page's caches are deleted.
  assert.deepEqual(log.deleted.sort(), ['trip-china-v1', 'trip-china-v2']);
  assert.equal(log.unregistered, 1);
  // Each tab it controls is sent to its own address again, which now reaches the network (and 404.html).
  assert.deepEqual(log.navigated, ['https://example.test/trip_2026_dec_china.html', 'https://example.test/trip_2026_dec_china.html?x=1#notes']);
  assert.equal(JSON.stringify(log.matchAllOptions), '{"type":"window"}');
  // The reload comes last: the caches are gone and the registration is removed before a tab asks for the page.
  assert.deepEqual(log.order, ['delete', 'delete', 'unregister', 'navigate', 'navigate']);
  // It never answers a request and keeps no cache.
  assert.deepEqual(Object.keys(listeners).sort(), ['activate', 'install']);
  assert.equal(/caches\.open|cache\.put|addAll|respondWith/.test(sw), false, 'the worker must not cache or answer');
});

test('worker at the old Shanghai address: a tab that cannot be reloaded does not stop the clean-up', async () => {
  const listeners = {};
  let unregistered = 0;
  const sandbox = {
    self: {
      addEventListener: (type, handler) => { listeners[type] = handler; },
      skipWaiting: () => Promise.resolve(),
      registration: { unregister: async () => { unregistered += 1; return true; } },
      clients: { matchAll: async () => [{ url: 'https://example.test/trip_2026_dec_china.html', navigate: async () => { throw new TypeError('not controlled'); } }] },
    },
    caches: { keys: async () => [], delete: async () => true },
  };
  vm.runInNewContext(read('trip_2026_dec_china.sw.js'), sandbox, { filename: 'trip_2026_dec_china.sw.js' });
  let done;
  listeners.activate({ waitUntil: (promise) => { done = promise; } });
  await assert.doesNotReject(done);
  assert.equal(unregistered, 1);
});
