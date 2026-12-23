// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'page_main.js'), 'utf8');
const NOW = 1750000000, DAY = 86400;

// One order per day, newest first.
const order = i => ({ order_sn: 'SN' + i, order_time: NOW - i * DAY, sort_id: `${NOW - i * DAY}x${i}`,
  order_goods: [{ goods_name: 'item {' + i + '} "q"' }] });
const range = (a, b) => Array.from({ length: b - a }, (_, k) => order(a + k));

function load({ ssr = [], store = null, total = 200 } = {}) {
  const requests = [];
  class XHR { addEventListener() {} }
  Object.assign(XHR.prototype, { open() {}, send() {}, setRequestHeader() {} });
  const body = {};
  if (store) body.__reactFiber$x = { stateNode: { itemsStore: store } };
  const ctx = {
    console: { log() {}, warn() {} }, URL, setTimeout: (f, ms) => { if (ms < 1000) setImmediate(f); },
    location: { href: 'https://mobile.pinduoduo.com/orders.html' },
    document: { body, addEventListener() {}, querySelectorAll: () => [] },
    XMLHttpRequest: XHR,
    fetch: async (url, opts = {}) => {
      if (String(url).endsWith('orders.html')) {
        return new Response(`<script>window.rawData=${JSON.stringify({ ordersStore: { orders: ssr } })};var a={};</script>`);
      }
      const b = JSON.parse(opts.body);
      requests.push(b);
      const start = b.offset ? Number(b.offset.split('x')[1]) + 1 : 0;
      return new Response(JSON.stringify({ orders: range(start, Math.min(start + 10, total)) }));
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, requests };
}

// Simulate the page loading its next page through the patched fetch.
async function pageLoads(ctx, offset) {
  await ctx.fetch('/proxy/api/order_list', { method: 'POST', body: JSON.stringify({ page: 2, offset }) });
  await new Promise(r => setTimeout(r, 5));
}
const sns = ctx => Array.from(ctx.__pddCollect(), o => o.order_sn);
const expected = (a, b) => range(a, b).map(o => o.order_sn);

test('orders missing from React state survive to export', async () => {
  const { ctx } = load({ store: range(2, 30) });
  await pageLoads(ctx, order(9).sort_id);
  await ctx.__pddFetchMissing(0);
  ctx.__pddStatus(0);
  assert.deepEqual(sns(ctx).slice(0, 30), expected(0, 30));
});

test('first orders come from page HTML when no API call was seen', async () => {
  const { ctx } = load({ ssr: range(0, 5) });
  await ctx.__pddFetchMissing(0);
  assert.deepEqual(sns(ctx), expected(0, 5));
});

test('grocery order without top-level SN does not hide the list', async () => {
  const grocery = { type: 2, sort_id: `${NOW + 5}x0`, orders: [{ order_sn: 'G1', order_goods: [] }] };
  const { ctx } = load({ ssr: [grocery, ...range(0, 3)] });
  await ctx.__pddFetchMissing(0);
  assert.equal(ctx.__pddCollect().length, 4);
});

test('single-order refresh requests are not replayed', async () => {
  const { ctx, requests } = load({ ssr: range(0, 30) });
  await pageLoads(ctx, order(29).sort_id);
  const listEndpoint = ctx.__pddApiEndpoint;
  await ctx.fetch('/proxy/api/order_list', { method: 'POST', body: JSON.stringify({ page: 1, type: 'refresh', key_word: 'SN5' }) });
  await new Promise(r => setTimeout(r, 5));
  assert.equal(ctx.__pddApiEndpoint, listEndpoint);
  requests.length = 0;
  await ctx.__pddFetchMissing(0);
  assert.ok(requests.every(r => !r.key_word));
});

test('does not modify the page own order list', async () => {
  const store = range(2, 12);
  const { ctx } = load({ store });
  await pageLoads(ctx, order(11).sort_id);
  await ctx.__pddFetchMissing(0);
  assert.equal(store.length, 10);
});

test('status reports cutoff only once list end is older than range', () => {
  const cutoff = NOW - 7.5 * DAY;
  assert.equal(load({ store: range(0, 7) }).ctx.__pddStatus(cutoff).reachedCutoff, false);
  assert.equal(load({ store: range(0, 20) }).ctx.__pddStatus(cutoff).reachedCutoff, true);
  assert.equal(load({ store: [order(100), ...range(0, 7)] }).ctx.__pddStatus(cutoff).reachedCutoff, false);
  assert.equal(load({ store: range(0, 20) }).ctx.__pddStatus(0).reachedCutoff, false);
});

test('replay stops at cutoff', async () => {
  const { ctx, requests } = load();
  await pageLoads(ctx, order(9).sort_id);
  requests.length = 0;
  await ctx.__pddFetchMissing(NOW - 15.5 * DAY);
  assert.equal(requests.length, 2);
  assert.deepEqual(sns(ctx).slice(0, 16), expected(0, 16));
});

test('replay stops when scrolling already loaded everything', async () => {
  const { ctx, requests } = load({ store: range(0, 200) });
  await pageLoads(ctx, order(9).sort_id);
  requests.length = 0;
  await ctx.__pddFetchMissing(0);
  assert.equal(requests.length, 2);
});
