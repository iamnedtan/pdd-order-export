// PDD Order Export - content bridge v7

(function() {
  if (window.__pddBridge) return;
  window.__pddBridge = true;

  function bgMsg(msg) {
    return new Promise(resolve =>
      chrome.runtime.sendMessage(msg, r => resolve(r))
    );
  }

  function downloadCSV(csv, name) {
    var b = new Blob([csv], {type: 'text/csv;charset=utf-8'});
    var u = URL.createObjectURL(b);
    var a = document.createElement('a');
    a.href = u; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(u); }, 1000);
  }

  function downloadXLSX(b64, name) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const b = new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const u = URL.createObjectURL(b);
    const a = document.createElement('a');
    a.href=u; a.download=name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(u), 1000);
  }

  let currentDateFilter = 0;
  let currentSgdRate = 0.19;
  let currentMaxOrders = 0;

  async function injectAndExtract(tabId) {
    const inj = await bgMsg({ action: 'inject_main', tabId });
    if (!inj?.ok) return { ok: false, error: '注入失败: ' + (inj?.error||'unknown') };

    const res = await bgMsg({ action: 'extract_csv', tabId, dateFilter: currentDateFilter, sgdRate: currentSgdRate, maxOrders: currentMaxOrders });
    if (!res?.ok) return { ok: false, error: 'scripting error: ' + (res?.error||'unknown') };

    const result = res.result;
    if (!result?.ok) return { ok: false, error: '订单数据为空。请确认订单已加载。' };

    return { ok: true, xlsx: result.xlsx, rowCount: result.rowCount, orderCount: result.orderCount };
  }

  // ── Auto-scroll ────────────────────────────────────────────────────────────
  // 1. Scroll down until the date range or max order count is covered, or no
  //    more orders load.
  // 2. Fetch orders that scrolling missed (the first ones are not sent by the API).
  // 3. Export.
  let running=false, runId=0, scrollT=null, checkT=null;

  function startScroll(tabId, onDone, onProg) {
    const run = ++runId;
    const cutoff = currentDateFilter > 0
      ? Math.floor(Date.now() / 1000) - currentDateFilter * 86400 : 0;
    let lastN = 0, stable = 0, busy = false;
    running = true;

    window.scrollTo(0, 0);
    scrollT = setInterval(() => window.scrollBy(0, window.innerHeight), 250);

    checkT = setInterval(async () => {
      if (busy) return;
      busy = true;
      const s = await bgMsg({ action: 'get_status', tabId, cutoff });
      busy = false;
      if (run !== runId || !running) return;

      const n = s?.count || 0;
      onProg(n, 'down');
      stable = n > 0 && n === lastN ? stable + 1 : 0;
      lastN = n;
      const enough = s?.reachedCutoff || (currentMaxOrders > 0 && n >= currentMaxOrders);
      if (!enough && stable < 5) return;

      clearInterval(scrollT); clearInterval(checkT);
      onProg(n, 'apiReplay');
      await bgMsg({ action: 'fetch_missing', tabId, cutoff });
      if (run !== runId || !running) return; // stopped by user
      stopScroll();
      onDone();
    }, 800);
  }

  function stopScroll() {
    clearInterval(scrollT); clearInterval(checkT);
    scrollT=checkT=null; running=false; runId++;
  }

  // ── Message handler ────────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _, respond) => {

    if (msg.action === 'ping') {
      respond({ ok: true, onOrderPage: /order/i.test(location.href + document.title) });
      return true;
    }

    if (msg.action === 'start') {
      if (running) { respond({ok:false,error:'Already running'}); return true; }
      const tabId = msg.tabId;
      currentDateFilter = msg.dateFilter ?? 0;
      currentSgdRate = msg.sgdRate ?? 0.19;
      currentMaxOrders = msg.maxOrders ?? 0;

      // Pre-inject so network patches are active before scroll
      bgMsg({ action: 'inject_main', tabId }).then(() => {
        startScroll(tabId,
          async () => {
            const r = await injectAndExtract(tabId);
            if (!r.ok) {
              chrome.runtime.sendMessage({event:'error', message: r.error});
              return;
            }
            downloadXLSX(r.xlsx, 'pdd_orders_' + new Date().toISOString().slice(0,10) + '.xlsx');
            chrome.runtime.sendMessage({event:'done', count: r.rowCount, orderCount: r.orderCount});
          },
          (n, phase) => chrome.runtime.sendMessage({event:'progress', count:n, phase: phase||'down'})
        );
      });

      respond({ok:true}); return true;
    }

    if (msg.action === 'stop') { stopScroll(); respond({ok:true}); return true; }

    if (msg.action === 'extract_only') {
      currentSgdRate = msg.sgdRate ?? 0.19;
      currentMaxOrders = msg.maxOrders ?? 0;
      injectAndExtract(msg.tabId).then(r => {
        if (!r.ok) { respond({ok:false, error:r.error}); return; }
        downloadXLSX(r.xlsx, 'pdd_orders_' + new Date().toISOString().slice(0,10) + '.xlsx');
        respond({ok:true, count:r.rowCount});
      });
      return true;
    }

    if (msg.action === 'debug') {
      bgMsg({ action: 'inject_main', tabId: msg.tabId }).then(() =>
        bgMsg({ action: 'debug_main', tabId: msg.tabId })
      ).then(r => {
        respond({ ok: true, info: {
          ...r?.info,
          domEls: document.querySelectorAll('[class*="order"],[class*="Order"]').length
        }});
      });
      return true;
    }
  });

  console.log('[PDD Export] Bridge v7 loaded');
})();
