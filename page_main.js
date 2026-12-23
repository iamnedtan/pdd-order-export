(function() {
  if (window.__pddMain) return;
  window.__pddMain = true;

  // Every order captured so far. This must stay our own array: never alias it to
  // PDD's React state, or orders missing from that state get lost.
  window.__pddOrders = [];
  const __index = new Map(); // order key -> position in __pddOrders

  function goodsOf(o) { return o.order_goods || o.orderGoods || []; }

  function orderKey(o) {
    if (!o || typeof o !== 'object') return '';
    const sub = Array.isArray(o.orders) ? o.orders[0] : null; // grocery orders nest the SN
    return String(o.order_sn || o.orderSn || sub?.order_sn || sub?.orderSn || '');
  }

  function isOrder(o) {
    return !!orderKey(o) && !!(o.order_goods || o.orderGoods || o.type != null || Array.isArray(o.orders));
  }

  // Check every element: one unusual order at the top must not hide the whole list.
  function isOrderList(arr) {
    return Array.isArray(arr) && arr.some(isOrder);
  }

  function orderTs(o) {
    const t = Number(o.order_time ?? o.orderTime ?? 0);
    if (t > 0) return t;
    const p = parseInt(String(o.sort_id || o.sortId || '').slice(0, 10), 10);
    return p > 1000000000 ? p : 0;
  }

  function mergeOrders(list) {
    if (!isOrderList(list)) return 0;
    let added = 0;
    for (const item of list) {
      if (!isOrder(item)) continue;
      const key = orderKey(item);
      const at = __index.get(key);
      if (at === undefined) {
        __index.set(key, window.__pddOrders.length);
        window.__pddOrders.push(item);
        added++;
      } else if (!goodsOf(window.__pddOrders[at]).length && goodsOf(item).length) {
        window.__pddOrders[at] = item; // same order, more detail
      }
    }
    if (added) console.log(`[PDD Export] +${added} orders (total: ${window.__pddOrders.length})`);
    return added;
  }

  // Lists are newest first, so the end of the list shows how far back we are.
  // Require the last 3 to be old, so one out-of-place order cannot stop loading.
  function listReachedCutoff(list, cutoff) {
    if (!(cutoff > 0) || !list) return false;
    const times = list.map(orderTs).filter(t => t > 0).slice(-3);
    return times.length > 0 && times.every(t => t < cutoff);
  }

  function digObj(obj, depth) {
    if (!obj || depth > 5 || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      try {
        const v = obj[k];
        if (Array.isArray(v)) mergeOrders(v);
        else if (v && typeof v === 'object') digObj(v, depth + 1);
      } catch(_) {}
    }
  }

  function hasOrderArrays(obj, depth) {
    if (!obj || depth > 5 || typeof obj !== 'object') return false;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (Array.isArray(v) && isOrderList(v)) return true;
      if (v && typeof v === 'object' && hasOrderArrays(v, depth + 1)) return true;
    }
    return false;
  }

  // ── API endpoint capture ──────────────────────────────────────────────────
  window.__pddApiEndpoint = null;

  function isOrderUrl(url) { return String(url || '').toLowerCase().includes('order'); }

  function makeEndpoint(url, method, headers, body) {
    const m = String(method || 'GET').toUpperCase();
    const h = {};
    try {
      if (headers && typeof headers.forEach === 'function' && !Array.isArray(headers)) headers.forEach((v, k) => { h[k] = v; });
      else if (Array.isArray(headers)) headers.forEach(([k, v]) => { h[k] = v; });
      else if (headers) Object.assign(h, headers);
    } catch(_) {}
    let bodyTemplate = '';
    if (m !== 'GET') {
      if (typeof body === 'string') bodyTemplate = body;
      else if (body) { try { bodyTemplate = JSON.stringify(body); } catch(_) {} }
    }
    return { url: new URL(url, location.href).toString(), method: m, headers: h, bodyTemplate };
  }

  // While orders scroll into view, the page also re-fetches them one at a time
  // (type "refresh", key_word = order number). Those cannot be paged through.
  function isListRequest(endpoint) {
    if (endpoint.method === 'GET') return !new URL(endpoint.url).searchParams.get('key_word');
    try {
      const b = JSON.parse(endpoint.bodyTemplate);
      return !b.key_word && b.type !== 'refresh';
    } catch(_) { return false; }
  }

  // Keep the latest request whose response really contained an order list.
  function handleOrderResponse(json, endpoint) {
    digObj(json, 0);
    if (hasOrderArrays(json, 0) && isListRequest(endpoint)) window.__pddApiEndpoint = endpoint;
  }

  // ── Server-rendered first page ────────────────────────────────────────────
  // The first orders come embedded in the HTML, not from the order API.
  function parseRawData(html) {
    const m = /window\.rawData\s*=\s*\{/.exec(html);
    if (!m) return null;
    const start = m.index + m[0].length - 1;
    let depth = 0, inStr = false;
    for (let i = start; i < html.length; i++) {
      const c = html[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch(_) { return null; }
      }
    }
    return null;
  }

  async function fetchFirstPageHTML() {
    try {
      const res = await _origFetch.call(window, location.href, { credentials: 'include' });
      const data = parseRawData(await res.text());
      if (data) digObj(data, 0);
      else console.log('[PDD Export] No rawData in page HTML');
    } catch(e) { console.warn('[PDD Export] first page HTML error:', e); }
  }

  // ── Single fetch interceptor ──────────────────────────────────────────────
  const _origFetch = window.fetch;
  window.fetch = async function(...args) {
    const req = args[0];
    const isRequest = !!req && typeof req === 'object' && 'url' in req;
    const url = isRequest ? req.url : String(req);
    const opts = args[1] || {};
    const res = await _origFetch.apply(this, args);

    if (isOrderUrl(url)) {
      try {
        const endpoint = makeEndpoint(url, opts.method || (isRequest && req.method),
          opts.headers || (isRequest && req.headers), opts.body);
        res.clone().json().then(j => handleOrderResponse(j, endpoint)).catch(() => {});
      } catch(_) {}
    }
    return res;
  };

  // ── XHR interceptor ──────────────────────────────────────────────────────
  const _origOpen = XMLHttpRequest.prototype.open;
  const _origSend = XMLHttpRequest.prototype.send;
  const _origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function(method, url) {
    this.__pddUrl = String(url || '');
    this.__pddHeaders = {};
    this.__pddMethod = method;
    return _origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
    if (this.__pddHeaders) this.__pddHeaders[name] = value;
    return _origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    const xhr = this;
    if (isOrderUrl(xhr.__pddUrl)) {
      xhr.addEventListener('load', function() {
        try {
          const json = xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText);
          handleOrderResponse(json, makeEndpoint(xhr.__pddUrl, xhr.__pddMethod, xhr.__pddHeaders, body));
        } catch(_) {}
      });
    }
    return _origSend.apply(this, arguments);
  };

  // ── Find all loaded orders from React component state ──────────────────────
  // Looks for the largest array of order objects on any component instance.
  // (PDD stores all loaded orders in a property like itemsStore / store / orders)
  window.__pddItemsStore = function() {
    const fk = Object.keys(document.body).find(k =>
      k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance')
    );
    if (!fk) return null;

    let best = null;
    let bestLen = 0;
    const queue = [document.body[fk]];
    const visited = new WeakSet();
    let count = 0;

    while (queue.length && count < 50000) {
      const f = queue.shift();
      if (!f || visited.has(f)) continue;
      visited.add(f); count++;

      try {
        const inst = f.stateNode;
        if (inst && typeof inst === 'object') {
          for (const key of Object.keys(inst)) {
            const val = inst[key];
            if (Array.isArray(val) && val.length > bestLen && isOrderList(val)) {
              best = val;
              bestLen = val.length;
            }
          }
        }
      } catch(_) {}

      try { if (f.child) queue.push(f.child); } catch(_) {}
      try { if (f.sibling) queue.push(f.sibling); } catch(_) {}
    }
    return best;
  };

  // ── React props harvester ─────────────────────────────────────────────────
  window.__pddPropsSearch = function() {
    const all = document.querySelectorAll('*');
    for (const el of all) {
      const k = Object.keys(el).find(k => k.startsWith('__reactProps'));
      if (!k) continue;
      try { digObj(el[k], 0); } catch(_) {}
    }
    return window.__pddOrders.length;
  };

  // ── React fiber BFS ───────────────────────────────────────────────────────
  window.__pddFiberSearch = function() {
    const fk = Object.keys(document.body).find(k =>
      k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance')
    );
    if (!fk) return window.__pddOrders.length;

    const queue = [document.body[fk]];
    const visited = new WeakSet();
    let count = 0;

    while (queue.length && count < 30000) {
      const f = queue.shift();
      if (!f || visited.has(f)) continue;
      visited.add(f); count++;

      try {
        const inst = f.stateNode;
        if (inst && typeof inst === 'object' && inst !== window) digObj(inst, 0);
        let ms = f.memoizedState; let d = 0;
        while (ms && d++ < 50) {
          digObj(ms.memoizedState, 0);
          if (ms.queue) digObj(ms.queue.lastRenderedState, 0);
          ms = ms.next;
        }
        digObj(f.memoizedProps, 0);
      } catch(_) {}

      try { if (f.child) queue.push(f.child); } catch(_) {}
      try { if (f.sibling) queue.push(f.sibling); } catch(_) {}
    }
    return window.__pddOrders.length;
  };

  // ── Find the first order array in a response ──────────────────────────────
  function findOrdersArray(obj, depth) {
    if (!obj || depth > 5 || typeof obj !== 'object') return null;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (Array.isArray(v) && isOrderList(v)) return v;
      if (v && typeof v === 'object') {
        const found = findOrdersArray(v, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  // ── Collect orders from page state ────────────────────────────────────────
  function harvest() {
    try { if (window.rawData) digObj(window.rawData, 0); } catch(_) {}
    let store = null;
    try { store = window.__pddItemsStore(); } catch(_) {}
    if (store && store.length) {
      mergeOrders(store);
    } else {
      try { window.__pddFiberSearch(); } catch(_) {}
      try { window.__pddPropsSearch(); } catch(_) {}
    }
    return store;
  }

  window.__pddStatus = function(cutoff) {
    const store = harvest();
    return {
      count: window.__pddOrders.length,
      reachedCutoff: listReachedCutoff(store && store.length ? store : window.__pddOrders, cutoff),
    };
  };

  // Everything captured, newest first. Orders without a time stay on top.
  window.__pddCollect = function() {
    harvest();
    const t = o => orderTs(o) || Infinity;
    return window.__pddOrders.slice().sort((a, b) => (t(a) === t(b) ? 0 : t(b) - t(a)));
  };

  // ── Fill gaps: replay the order API from page 1 ───────────────────────────
  // Scrolling already loaded the later pages, so this normally needs only a few
  // requests. It stops at the cutoff or after 2 pages in a row with nothing new.
  window.__pddFetchMissing = async function(cutoff) {
    harvest();
    await fetchFirstPageHTML();

    const ep = window.__pddApiEndpoint;
    if (!ep) {
      console.log('[PDD Export] No API endpoint captured, skipping replay');
      return window.__pddOrders.length;
    }

    // PDD pages by offset only; its own requests always send page 1.
    let cursor = null;
    let idlePages = 0;
    for (let page = 1; page <= 100 && idlePages < 2; page++) {
      try {
        let url = ep.url;
        const opts = { method: ep.method, headers: ep.headers, credentials: 'include' };

        if (ep.method === 'GET') {
          const u = new URL(url);
          if (cursor) u.searchParams.set('offset', String(cursor));
          else u.searchParams.delete('offset');
          url = u.toString();
        } else {
          const body = JSON.parse(ep.bodyTemplate);
          if (cursor) body.offset = cursor;
          else delete body.offset;
          opts.body = JSON.stringify(body);
        }

        const res = await _origFetch.call(window, url, opts);
        const json = await res.json();
        const before = window.__pddOrders.length;
        digObj(json, 0);
        const added = window.__pddOrders.length - before;
        const list = findOrdersArray(json, 0);
        console.log(`[PDD Export] Replay page ${page}: status ${res.status}, +${added} orders`);

        if (!list) break;
        if (listReachedCutoff(list, cutoff)) break;
        idlePages = added === 0 ? idlePages + 1 : 0;

        const last = list[list.length - 1];
        const next = last.offset || last.sort_id || last.sortId || null;
        if (!next || next === cursor) break;
        cursor = next;
        await new Promise(r => setTimeout(r, 300));
      } catch(e) {
        console.warn('[PDD Export] Replay error at page', page, ':', e);
        break;
      }
    }
    return window.__pddOrders.length;
  };

  // Keep the first page early, before scrolling can change page state.
  document.addEventListener('DOMContentLoaded', () => {
    try { if (window.rawData) digObj(window.rawData, 0); } catch(_) {}
  });
  setTimeout(harvest, 2000);

  console.log('[PDD Export] MAIN world v7 ready');
})();
