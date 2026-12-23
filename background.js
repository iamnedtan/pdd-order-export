// Background service worker v6
// Key fix: extract + format CSV entirely inside MAIN world, return only the string.

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.action === 'inject_main') {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      files: ['page_main.js'],
      world: 'MAIN'
    }).then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.action === 'get_order_count') {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      world: 'MAIN',
      func: () => {
        try {
          const store = window.__pddItemsStore && window.__pddItemsStore();
          if (store && store.length > 0) {
            window.__pddOrders = store;
            window.__pddOrders._fromStore = true;
          }
        } catch(_) {}
        if (!window.__pddOrders._fromStore) {
          try { window.__pddFiberSearch && window.__pddFiberSearch(); } catch(_) {}
          try { window.__pddPropsSearch && window.__pddPropsSearch(); } catch(_) {}
        }
        return (window.__pddOrders || []).length;
      }
    }).then(r => sendResponse({ ok: true, count: r[0]?.result || 0 }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Fetch all pages via API replay, then return count
  if (msg.action === 'fetch_all_pages') {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      world: 'MAIN',
      func: async () => {
        try { await window.__pddFetchAllPages(); } catch(e) { console.warn(e); }
        return (window.__pddOrders || []).length;
      }
    }).then(r => sendResponse({ ok: true, count: r[0]?.result || 0 }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Build XLSX in MAIN world (inject SheetJS, then extract + format)
  if (msg.action === 'extract_csv') {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      world: 'MAIN',
      files: ['lib/xlsx.mini.min.js']
    }).then(() => {
      return chrome.scripting.executeScript({
        target: { tabId: msg.tabId },
        world: 'MAIN',
        func: async (dateFilter, sgdRate, maxOrders) => {
          function getOrderTs(item) {
            let t = Number(item.order_time ?? item.orderTime ?? 0);
            if (t > 0) return t;
            const sid = item.sort_id || item.sortId || '';
            if (sid) { const p = parseInt(sid.slice(0, 10), 10); if (p > 1000000000) return p; }
            return 0;
          }

          function dateKey(ts) {
            const d = new Date(ts * 1000);
            return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
          }

          try {
            const store = window.__pddItemsStore && window.__pddItemsStore();
            if (store && store.length > 0) { window.__pddOrders = store; window.__pddOrders._fromStore = true; }
          } catch(_) {}
          if (!window.__pddOrders?._fromStore) {
            try { window.__pddFiberSearch && window.__pddFiberSearch(); } catch(_) {}
            try { window.__pddPropsSearch && window.__pddPropsSearch(); } catch(_) {}
          }

          let orders = window.__pddOrders || [];
          if (!orders.length) return { ok: false, error: 'no_orders' };
          const rc = orders._replayCount || 0;
          if (rc > 0) { const replay = orders.splice(0, rc); window.__pddOrders = replay.concat(orders); orders = window.__pddOrders; }
          if (maxOrders > 0 && orders.length > maxOrders) orders = orders.slice(0, maxOrders);

          const cutoff = dateFilter > 0 ? Math.floor(Date.now() / 1000) - dateFilter * 86400 : 0;

          function fmtTime(ts) { if (!ts) return ''; const d = new Date(Number(ts) * 1000); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; }
          function fen2yuan(v) { return v == null ? '' : (Number(v)/100).toFixed(2); }
          function safe(v) { return v == null ? '' : String(v); }

          function makeRow(item, g) {
            const orderAmtFen = Number(item.order_amount ?? item.orderAmount) || 0;
            return [safe(item.order_sn || item.orderSn), fmtTime(item.order_time || item.orderTime), safe(item.mall?.mall_name || item.mall?.mallName), safe(item.order_status_prompt || item.orderStatusPrompt), safe(g?.goods_name || g?.goodsName), safe(g?.spec), fen2yuan(g?.goods_price ?? g?.goodsPrice), safe(g?.goods_number ?? g?.goodsNumber), fen2yuan(orderAmtFen), sgdRate.toFixed(4), (orderAmtFen / 100 * sgdRate).toFixed(2), g?.goods_id ? 'https://mobile.pinduoduo.com/goods.html?goods_id='+(g.goods_id||g.goodsId) : '', '普通订单'];
          }
          function makeRow2(item, sub, g) {
            const orderAmtFen = Number(item.display_amount ?? item.displayAmount) || 0;
            return [safe(item.order_sn || item.orderSn || sub?.order_sn || sub?.orderSn), fmtTime(parseInt((item.sort_id || item.sortId || '').slice(0,10))), safe(item.mall?.mall_name || item.mall?.mallName || '多多买菜'), safe(item.order_status_prompt || item.orderStatusPrompt), safe(g?.goods_name || g?.goodsName), safe(g?.spec), fen2yuan(g?.goods_price ?? g?.goodsPrice), safe(g?.goods_number ?? g?.goodsNumber), fen2yuan(orderAmtFen), sgdRate.toFixed(4), (orderAmtFen / 100 * sgdRate).toFixed(2), '多多买菜', '多多买菜'];
          }

          const csvRows = [['订单号','下单时间','店铺','状态','商品名称','规格','商品单价','数量','订单总额','汇率(CNY→SGD)','订单总额(SGD)','商品链接','类型']];
          let parsed = 0, subtotalDate = '', subtotalCNY = 0, subtotalSGD = 0;

          function flushSubtotal() { if (subtotalDate) csvRows.push(['小计 (' + subtotalDate + ')', '', '', '', '', '', '', '', subtotalCNY.toFixed(2), '', subtotalSGD.toFixed(2), '', '']); }

          for (const item of orders) {
            try {
              if (cutoff > 0) { const ts = getOrderTs(item); if (ts > 0 && ts < cutoff) continue; }
              const orderAmtFen = Number(item.order_amount ?? item.orderAmount ?? item.display_amount ?? item.displayAmount ?? 0);
              const dk = dateKey(getOrderTs(item));
              if (dk && dk !== subtotalDate) { flushSubtotal(); subtotalDate = dk; subtotalCNY = 0; subtotalSGD = 0; }
              subtotalCNY += orderAmtFen / 100; subtotalSGD += orderAmtFen / 100 * sgdRate;
              const goods = item.order_goods || item.orderGoods || [], subs = item.orders || [];
              const isGrocery = item.type === 2 || (subs.length > 0 && goods.length === 0);
              if (isGrocery) {
                if (!subs.length) { csvRows.push(makeRow2(item,null,null)); parsed++; continue; }
                for (const sub of subs) { const sg = sub?.order_goods || sub?.orderGoods || []; if (!sg.length) { csvRows.push(makeRow2(item,sub,null)); parsed++; } else sg.forEach(g => { csvRows.push(makeRow2(item,sub,g)); parsed++; }); }
              } else { if (!goods.length) { csvRows.push(makeRow(item,null)); parsed++; } else goods.forEach(g => { csvRows.push(makeRow(item,g)); parsed++; }); }
            } catch(e) { console.warn('[PDD Export] parse error', e, item); }
          }
          flushSubtotal();

          const ws = XLSX.utils.aoa_to_sheet(csvRows);
          for (let c = 0; c < csvRows[0].length; c++) { const a = XLSX.utils.encode_cell({r:0,c}); if (ws[a]) ws[a].s = {font:{bold:true}}; }
          for (let r = 1; r < csvRows.length; r++) { if ((csvRows[r][0]||'').startsWith('小计 (')) for (let c = 0; c < csvRows[r].length; c++) { const a = XLSX.utils.encode_cell({r,c}); if (ws[a]) ws[a].s = {font:{bold:true}}; } }
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, 'Orders');
          const wbout = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
          const bytes = new Uint8Array(wbout);
          let binary = ''; for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);

          return { ok: true, xlsx: btoa(binary), orderCount: orders.length, rowCount: parsed };
        },
        args: [msg.dateFilter ?? 0, msg.sgdRate ?? 0.19, msg.maxOrders ?? 0]
      });
    }).then(r => sendResponse({ ok: true, result: r[0]?.result }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.action === 'debug_main') {
    chrome.scripting.executeScript({
      target: { tabId: msg.tabId },
      world: 'MAIN',
      func: () => {
        let fiber=-1, props=-1, storeCount=-1;
        try { fiber = window.__pddFiberSearch ? window.__pddFiberSearch() : -1; } catch(_) {}
        try { props = window.__pddPropsSearch ? window.__pddPropsSearch() : -1; } catch(_) {}
        try {
          const s = window.__pddItemsStore && window.__pddItemsStore();
          if (s) storeCount = s.length;
        } catch(_) {}

        // Peek at first order structure
        const first = (window.__pddOrders||[])[0];
        let peek = null;
        if (first) {
          const keys = Object.keys(first);
          // Find array-valued keys (likely goods lists)
          const arrayKeys = keys.filter(k => Array.isArray(first[k]));
          const arraySizes = {};
          arrayKeys.forEach(k => arraySizes[k] = first[k].length);
          // Peek into first array child
          let firstChild = null;
          if (arrayKeys.length > 0) {
            const arr = first[arrayKeys[0]];
            if (arr[0]) firstChild = Object.keys(arr[0]).slice(0, 20);
          }
          peek = {
            type: first.type,
            order_sn: first.order_sn,
            orderSn: first.orderSn,
            allKeys: keys,
            arrayKeys: arraySizes,
            firstChildKeys: firstChild,
          };
        }

        return {
          mainReady: !!window.__pddMain,
          intercepted: (window.__pddOrders||[]).length,
          afterFiber: fiber,
          afterProps: props,
          itemsStore: storeCount,
          firstOrder: peek,
          url: location.href,
        };
      }
    }).then(r => sendResponse({ ok: true, info: r[0]?.result }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }

});
