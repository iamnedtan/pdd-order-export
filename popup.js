// PDD Order Export - Popup v5

const dot          = document.getElementById('dot');
const statusLabel  = document.getElementById('status-label');
const progressWrap = document.getElementById('progress-wrap');
const progressBar  = document.getElementById('progress-bar');
const btnStart     = document.getElementById('btn-start');
const btnStop      = document.getElementById('btn-stop');
const btnExtract   = document.getElementById('btn-extract');
const btnDebug     = document.getElementById('btn-debug');

const dateSlider = document.getElementById('date-slider');
const dateVal    = document.getElementById('date-val');
const dateAll    = document.getElementById('date-all');
const rateInput = document.getElementById('rate-input');
const maxOrdersInput = document.getElementById('max-orders-input');
const toast        = document.getElementById('toast');

let isRunning = false;
let currentTabId = null;

function showToast(msg, type='', duration=3500) {
  toast.textContent = msg;
  toast.className = `toast show ${type}`;
  setTimeout(() => { toast.className = 'toast'; }, duration);
}

function setStatus(dotClass, html, pulse=false) {
  dot.className = `dot ${dotClass} ${pulse ? 'pulse' : ''}`;
  statusLabel.innerHTML = html;
}

function setRunning(count, phaseLabel, targetCount) {
  const badge = count > 0 ? `<span class="count-badge">${count}</span>` : '';
  const phase = phaseLabel || ' ↓ 加载中…';
  setStatus('red', `${phase} ${badge}`, true);
  progressWrap.classList.add('show');
  const target = targetCount || 100;
  const pct = target > 0 ? Math.min(90, (count / target) * 100) : Math.min(10 + count/5, 85);
  progressBar.style.width = pct + '%';
}

async function getActiveTab() {
  return new Promise(resolve => chrome.tabs.query({ active: true, currentWindow: true }, t => resolve(t[0])));
}

async function sendToContent(tabId, msg) {
  return new Promise(resolve => {
    chrome.tabs.sendMessage(tabId, { ...msg, tabId }, r => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(r);
    });
  });
}

// Listen for events from content script
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.event === 'progress') {
    const phaseLabel = msg.phase === 'apiReplay' ? ' 🔄 补全数据…'
      : msg.phase === 'up' ? ' ↑ 回扫中…' : ' ↓ 加载中…';
    setRunning(msg.count, phaseLabel);
  }
  if (msg.event === 'done') {
    isRunning = false;
    btnStart.disabled = false;
    btnStop.style.display = 'none';
    btnExtract.disabled = false;
    progressWrap.classList.remove('show');
    progressBar.style.width = '100%';
    setStatus('green', `✅ 导出完成！${msg.orderCount} 个订单 → ${msg.count} 行`);
    showToast(`✅ 已导出 ${msg.count} 条`, 'success', 4000);
  }
  if (msg.event === 'error') {
    isRunning = false;
    btnStart.disabled = false;
    btnStop.style.display = 'none';
    btnExtract.disabled = false;
    progressWrap.classList.remove('show');
    setStatus('red', `❌ ${msg.message}`);
    showToast('❌ ' + msg.message, 'error', 6000);
  }
});

async function checkTab() {
  const tab = await getActiveTab();
  if (!tab || !tab.url?.includes('mobile.pinduoduo.com')) {
    setStatus('', '请先打开 mobile.pinduoduo.com<br><small>Open mobile.pinduoduo.com first</small>');
    return;
  }
  currentTabId = tab.id;
  try {
    const resp = await sendToContent(tab.id, { action: 'ping' });
    if (resp?.ok) {
      if (resp.onOrderPage) {
        setStatus('green', '已在订单页 ✓');
      } else {
        setStatus('', '请打开订单页面<br><small>Open Orders page</small>');
      }
      btnStart.disabled = false;
      btnExtract.disabled = false;
    } else {
      setStatus('', '请刷新页面后重试<br><small>Refresh the page and try again</small>');
    }
  } catch(e) {
    setStatus('', '请刷新页面后重试<br><small>Refresh the page and try again</small>');
  }
}

btnStart.addEventListener('click', async () => {
  if (isRunning) return;
  const tab = await getActiveTab();
  if (!tab) return;
  const dateFilter = dateAll.checked ? -1 : parseInt(dateSlider.value) || 60;
  const sgdRate = parseFloat(rateInput.value) || 0.19;
  const maxOrders = parseInt(maxOrdersInput.value) || 0;
  isRunning = true;
  btnStart.disabled = true;
  btnExtract.disabled = true;
  btnStop.style.display = '';
  setRunning(0, '');
  const resp = await sendToContent(tab.id, { action: 'start', tabId: tab.id, dateFilter, sgdRate, maxOrders });
  if (!resp?.ok) {
    isRunning = false;
    btnStart.disabled = false;
    btnStop.style.display = 'none';
    btnExtract.disabled = false;
    progressWrap.classList.remove('show');
    setStatus('red', '无法启动 — 请刷新页面重试');
    showToast('❌ 启动失败', 'error');
  }
});

btnStop.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (tab) await sendToContent(tab.id, { action: 'stop' });
  isRunning = false;
  btnStart.disabled = false;
  btnStop.style.display = 'none';
  btnExtract.disabled = false;
  progressWrap.classList.remove('show');
  setStatus('', '已停止 / Stopped');
});

btnExtract.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;
  setStatus('', '正在提取…', true);
  const sgdRate = parseFloat(rateInput.value) || 0.19;
  const maxOrders = parseInt(maxOrdersInput.value) || 0;
  const resp = await sendToContent(tab.id, { action: 'extract_only', tabId: tab.id, sgdRate, maxOrders });
  if (resp?.ok) {
    setStatus('green', `✅ 已导出 ${resp.count} 条订单`);
    showToast(`✅ 导出 ${resp.count} 条`, 'success');
  } else {
    setStatus('red', resp?.error || '提取失败');
    showToast('❌ ' + (resp?.error || '失败'), 'error');
  }
});

btnDebug.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;
  const resp = await sendToContent(tab.id, { action: 'debug', tabId: tab.id });
  if (resp?.ok) {
    const i = resp.info;
    const peek = i.firstOrder ? JSON.stringify(i.firstOrder, null, 2) : 'none';
    alert([
      'MAIN world ready: ' + i.mainReady,
      'Intercepted (network): ' + i.intercepted,
      'After fiber search: ' + i.afterFiber,
      'After props search: ' + i.afterProps,
      'DOM [class*=order] els: ' + i.domEls,
      'URL: ' + i.url,
      '',
      'First order peek:',
      peek,
    ].join('\n'));
  } else {
    alert('Debug failed: ' + (resp?.error || 'no response'));
  }
});

checkTab();

// ── Debug: log to page console so user can copy ──────────────────────────────
// Override the debug button to use console instead of alert
document.getElementById('btn-debug').removeEventListener('click', () => {});
document.getElementById('btn-debug').onclick = async () => {
  const tab = await getActiveTab();
  if (!tab) return;
  const resp = await sendToContent(tab.id, { action: 'debug', tabId: tab.id });
  const info = resp?.info || { error: resp?.error || 'no response' };

  // Log to the PAGE console (visible in DevTools on the PDD tab)
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: (data) => {
      console.clear();
      console.log('%c╔══ PDD Export Debug ══╗', 'color:#e4393c;font-weight:bold;font-size:15px');
      console.log('%cCopy the line below (right-click → Copy → Copy object, or Ctrl+A then Ctrl+C):', 'color:orange');
      console.log(data);
      console.log('%c--- Raw JSON (select all & copy) ---', 'color:orange');
      console.log(JSON.stringify(data, null, 2));
      console.log('%c╚══ PDD Export Debug ══╝', 'color:#e4393c;font-weight:bold;font-size:15px');
    },
    args: [info]
  });

  // Also open DevTools automatically if possible
  alert('✅ Debug info logged to console!\n\n1. Press F12 → Console tab\n2. Find the red "PDD Export Debug" header\n3. The JSON below it is fully selectable — Ctrl+A to select all, then copy\n\n(DevTools must be open on the pinduoduo tab, not the extensions popup)');
};

// ── Date Slider ─────────────────────────────────────────────────────────────
const dateRange = document.getElementById('date-range');

function updateDateRange() {
  const days = dateAll.checked ? -1 : parseInt(dateSlider.value) || 60;
  if (days <= 0) {
    dateRange.textContent = '';
    return;
  }
  const now = new Date();
  const from = new Date(now);
  from.setDate(from.getDate() - days);
  const fmt = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  dateRange.textContent = `${fmt(from)} ~ ${fmt(now)}`;
}

dateSlider.addEventListener('input', () => {
  dateVal.textContent = dateSlider.value + ' 天';
  updateDateRange();
});
dateAll.addEventListener('change', () => {
  dateSlider.disabled = dateAll.checked;
  dateVal.textContent = dateAll.checked ? '全部 / ALL' : dateSlider.value + ' 天';
  updateDateRange();
});

// Initial date range display
updateDateRange();
