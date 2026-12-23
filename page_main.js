(function() {
  if (window.__pddMain) return;
  window.__pddMain = true;

  window.__pddOrders = [];
  const __seen = new Set();

  function isOrderList(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return false;
    const f = arr[0];
    return f && (f.order_sn || f.orderSn) && (f.order_goods || f.orderGoods || f.type != null);
  }

  function mergeOrders(list) {
    if (!isOrderList(list)) return 0;
    let added = 0;
    for (const item of list) {
      const key = item.order_sn || item.orderSn || JSON.stringify(item).slice(0, 80);
      if (!__seen.has(key)) {
        __seen.add(key);
        window.__pddOrders.push(item);
        added++;
      }
    }
    if (added) console.log(`[PDD Export] +${added} orders (total: ${window.__pddOrders.length})`);
    return added;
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

  // ── API endpoint capture (deferred until response confirms orders) ────────
  window.__pddApiEndpoint = null;
  let __pendingEndpoint = null;

  function setPendingEndpoint(url, method, headers, body) {
    if (window.__pddApiEndpoint) return;
    if (!url || !url.toLowerCase().includes('order')) return;

    const isGet = !method || String(method).toUpperCase() === 'GET';
    const actualMethod = isGet ? 'GET' : (method || 'POST');

    let h = {};
    try {
      if (headers && typeof headers === 'object') {
        if (headers.forEach) headers.forEach((v, k) => { h[k] = v; });
        else Object.assign(h, headers);
      }
    } catch(_) {}

    let bodyStr = '';
    if (!isGet) {
      if (typeof body === 'string') bodyStr = body;
      else if (body && typeof body === 'object') {
        try { bodyStr = JSON.stringify(body); } catch(_) {}
      }
    }

    __pendingEndpoint = { url, method: actualMethod, headers: h, bodyTemplate: bodyStr };
  }

  function confirmEndpoint() {
    if (window.__pddApiEndpoint) return;
    if (!__pendingEndpoint) return;
    window.__pddApiEndpoint = __pendingEndpoint;
    __pendingEndpoint = null;
    console.log('[PDD Export] Captured API endpoint:', window.__pddApiEndpoint.method, window.__pddApiEndpoint.url);
  }

  // ── Fetch raw server HTML to get SSR data (before React modifies it) ────
  (function fetchRawHTML() {
    try {
      fetch(location.href, { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function(r) { return r.text(); })
        .then(function(html) {
          // Look for rawData with goodsSet in the raw HTML
          var match = html.match(/window\.rawData\s*=\s*(\{[\s\S]+?\});/);
          if (match) {
            try {
              var data = JSON.parse(match[1]);
              if (data.goodsSet && data.goodsList) {
                console.log('[PDD Export] Fetched raw HTML: found goodsSet with', data.goodsList.length, 'items');
              } else {
                console.log('[PDD Export] Fetched raw HTML: rawData has keys:', Object.keys(data).slice(0,20));
              }
            } catch(e) {
              console.log('[PDD Export] Failed to parse rawData from HTML:', e.message);
            }
          } else {
            console.log('[PDD Export] No rawData found in fetched HTML');
          }
        })
        .catch(function(e) { console.log('[PDD Export] fetch raw HTML error:', e.message); });
    } catch(e) {}
  })();

  // ── Single fetch interceptor ──────────────────────────────────────────────
  const _origFetch = window.fetch;
  window.fetch = async function(...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
    const opts = args[1] || {};

    if (url.toLowerCase().includes('order')) {
      setPendingEndpoint(url, opts.method, opts.headers, opts.body);
      const res = await _origFetch.apply(this, args);
      try {
        res.clone().json().then(j => {
          const before = window.__pddOrders.length;
          digObj(j, 0);
          if (window.__pddOrders.length > before) confirmEndpoint();
        }).catch(() => {});
      } catch(_) {}
      return res;
    }

    const res = await _origFetch.apply(this, args);
    return res;
  };

  // ── XHR interceptor ──────────────────────────────────────────────────────
  const _origOpen = XMLHttpRequest.prototype.open;
  const _origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url) {
    this.__pddUrl = typeof url === 'string' ? url : '';
    this.__pddMethod = method;
    return _origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function(body) {
    const xhr = this;
    const url = xhr.__pddUrl || '';

    if (url.toLowerCase().includes('order')) {
      setPendingEndpoint(url, xhr.__pddMethod, null, body);
    }

    xhr.addEventListener('load', function() {
      try {
        const json = JSON.parse(xhr.responseText);
        if (url.toLowerCase().includes('order')) {
          const before = window.__pddOrders.length;
          digObj(json, 0);
          if (window.__pddOrders.length > before) confirmEndpoint();
        }
      } catch(_) {}
    });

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

  // ── Direct API fetch (cursor-based pagination) ────────────────────────────
  window.__pddFetchAllPages = async function() {
    const ep = window.__pddApiEndpoint;
    if (!ep) {
      console.log('[PDD Export] No API endpoint captured yet');
      return window.__pddOrders.length;
    }

    const __replayStartLen = window.__pddOrders.length;
    console.log('[PDD Export] Replaying API to fetch all pages...');
    console.log('[PDD Export] Endpoint:', ep.method, ep.url);
    console.log('[PDD Export] Headers:', JSON.stringify(ep.headers));
    console.log('[PDD Export] Body template:', ep.bodyTemplate);

    let cursor = null;
    let pageNum = 1;
    let emptyPages = 0;
    let foundFirstBatch = false;
    while (emptyPages < 2 && pageNum <= 100) {
      try {
        let requestUrl = ep.url;
        const requestOpts = {
          method: ep.method,
          headers: ep.headers,
          credentials: 'include',
        };

        if (ep.method === 'GET') {
          const urlObj = new URL(requestUrl);
          if (cursor) {
            urlObj.searchParams.set('offset', String(cursor));
            urlObj.searchParams.set('page', String(pageNum));
          } else {
            if (!urlObj.searchParams.has('offset')) {
              urlObj.searchParams.set('page', String(pageNum));
            }
          }
          requestUrl = urlObj.toString();
        } else {
          let newBody = ep.bodyTemplate;
          try {
            const parsed = JSON.parse(newBody);
            parsed.page = pageNum;
            if (cursor !== null) {
              parsed.offset = cursor;
            } else {
              delete parsed.offset;
            }
            newBody = JSON.stringify(parsed);
          } catch(_) {
            newBody = newBody.replace(/"page"\s*:\s*\d+/g, `"page":${pageNum}`);
            if (cursor !== null) {
              newBody = newBody.replace(/"offset"\s*:\s*"[^"]*"/g, `"offset":"${cursor}"`);
              newBody = newBody.replace(/"offset"\s*:\s*\d+/g, `"offset":"${cursor}"`);
            }
          }
          requestOpts.body = newBody;
        }

        console.log('[PDD Export] Request page', pageNum, 'cursor:', cursor);
        const res = await fetch(requestUrl, requestOpts);
        const text = await res.text();
        let json;
        try { json = JSON.parse(text); } catch(_) { json = null; }
        console.log('[PDD Export] Response status:', res.status);
        if (json) {
          const keys = Object.keys(json);
          console.log('[PDD Export] Response keys:', JSON.stringify(keys));
          const before = window.__pddOrders.length;
          digObj(json, 0);
          const added = window.__pddOrders.length - before;
          const hadOrders = hasOrderArrays(json, 0);

          const ordersArr = findOrdersArray(json, 0);
          let nextCursor = null;
          if (ordersArr && ordersArr.length > 0) {
            const lastOrder = ordersArr[ordersArr.length - 1];
            nextCursor = lastOrder.offset || lastOrder.sort_id || null;
          }

          console.log(`[PDD Export] Page ${pageNum}: +${added} orders (hadOrders=${hadOrders}, nextCursor=${nextCursor})`);
          if (added > 0) foundFirstBatch = true;
          if (!hadOrders) {
            emptyPages++;
          } else {
            emptyPages = 0;
            if (foundFirstBatch && added === 0) {
              console.log('[PDD Export] Found all new orders (gap only on first page), stopping early');
              break;
            }
            cursor = nextCursor;
            if (!nextCursor) {
              console.log('[PDD Export] No cursor in last order, pagination may be incomplete');
              break;
            }
          }
        } else {
          console.log('[PDD Export] Response (non-JSON):', text.slice(0, 200));
          emptyPages++;
        }

        pageNum++;
        await new Promise(r => setTimeout(r, 300));
      } catch(e) {
        console.warn('[PDD Export] API replay error at page', pageNum, ':', e);
        break;
      }
    }

    if (window.__pddOrders.length > __replayStartLen) {
      const replayAdded = window.__pddOrders.splice(__replayStartLen);
      window.__pddOrders = replayAdded.concat(window.__pddOrders);
      window.__pddOrders._replayCount = replayAdded.length;
      console.log(`[PDD Export] Moved ${replayAdded.length} API-replay orders to top`);
    } else {
      window.__pddOrders._replayCount = 0;
    }
    console.log(`[PDD Export] API replay done. Total: ${window.__pddOrders.length}`);
    return window.__pddOrders.length;
  };

  // Harvest orders from PDD's internal state after page loads
  setTimeout(() => {
    try {
      const store = window.__pddItemsStore && window.__pddItemsStore();
      if (store && store.length > 0) {
        window.__pddOrders = store;
        window.__pddOrders._fromStore = true;
        console.log(`[PDD Export] Loaded ${store.length} orders from itemsStore`);
        return;
      }
    } catch(_) {}
    try { window.__pddFiberSearch(); } catch(_) {}
    try { window.__pddPropsSearch(); } catch(_) {}
  }, 2000);

  console.log('[PDD Export] MAIN world v6 ready');
})();
