/* 清约调试 OS — renderer logic */
(function () {
  'use strict';

  const api = window.api;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ------------------------------------------------------------------
  // Toast & modal
  // ------------------------------------------------------------------
  function toast(msg, type = '') {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    }, type === 'error' ? 3600 : 2400);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function openModal(opts) {
    const mask = $('#modalMask');
    $('#modalIcon').textContent = opts.icon || '✓';
    $('#modalTitle').textContent = opts.title || '完成';
    $('#modalSub').textContent = opts.sub || '';
    $('#modalBody').innerHTML = opts.html || '';
    const foot = mask.querySelector('.modal-foot');
    foot.innerHTML = '';
    const actions = opts.actions || [{ label: '知道了', cls: 'btn-primary', onClick: closeModal }];
    actions.forEach(a => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.cls || 'btn-soft');
      b.textContent = a.label;
      if (a.id) b.id = a.id;
      b.addEventListener('click', () => {
        if (a.closeAfter !== false) closeModal();
        if (a.onClick) a.onClick();
      });
      foot.appendChild(b);
    });
    if (opts.lock) mask.dataset.locked = '1'; else delete mask.dataset.locked;
    mask.classList.add('show');
  }
  function closeModal() { $('#modalMask').classList.remove('show'); delete $('#modalMask').dataset.locked; }
  $('#modalOk').addEventListener('click', closeModal);
  $('#modalMask').addEventListener('click', (e) => { if (e.target.id === 'modalMask' && !$('#modalMask').dataset.locked) closeModal(); });

  function fmtBytes(n) {
    if (!n) return '0 MB';
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    return Math.round(n / 1024 / 1024) + ' MB';
  }

  // ------------------------------------------------------------------
  // Navigation & window
  // ------------------------------------------------------------------
  let currentPage = 'driver';
  const viewport = $('#viewport');
  const navItems = $$('.nav-item');
  const indicator = $('#navIndicator');

  function positionIndicator() {
    const active = navItems.find(b => b.dataset.target === currentPage) || navItems[0];
    indicator.style.width = active.offsetWidth + 'px';
    indicator.style.transform = `translateX(${active.offsetLeft - 6}px)`;
  }

  function switchPage(target) {
    if (!target || target === currentPage) return;
    currentPage = target;
    $$('.page').forEach(p => p.classList.toggle('active', p.dataset.page === target));
    navItems.forEach(b => b.classList.toggle('active', b.dataset.target === target));
    positionIndicator();
    viewport.scrollTop = 0;
    if (target === 'optimize') reloadOptState(false);
    if (target === 'cpu') { reloadCpuState(true); renderHwBoost(); }
  }

  navItems.forEach(b => b.addEventListener('click', () => switchPage(b.dataset.target)));
  window.addEventListener('resize', positionIndicator);

  $('#btnMin').addEventListener('click', () => api.minimize());
  $('#btnMax').addEventListener('click', () => api.toggleMaximize());
  $('#btnClose').addEventListener('click', () => api.closeWindow());

  // ------------------------------------------------------------------
  // Driver page
  // ------------------------------------------------------------------
  const SERIES_ORDER = ['rtx50', 'rtx40', 'rtx30', 'rtx20', 'gtx10', 'amd', 'intel'];
  const state = {
    info: null,
    driverDb: {},
    gpuIdx: 0,
    series: 'rtx30',
    detectedSeries: null,
    seriesManual: false,
    download: { id: null, busy: false, mode: null, version: null, path: null },
    cleanInstall: { busy: false, last: null },
    filter: { key: 'fps', params: null, dirtyCustom: false, curves: null, presets: [], customPresets: [] },
    opt: { saved: {}, pending: {}, dirty: false, busy: false, loaded: false, slim: false, slimBusy: false, slimAction: '' },
    cpu: { saved: {}, pending: {}, dirty: false, busy: false, loaded: false, hwBusy: false },
    comboBusy: false
  };

  function detectSeries(name) {
    if (!name) return null;
    const n = name.toUpperCase();
    if (/RTX\s*50\d{2}|RTX\s*50\b/.test(n)) return 'rtx50';
    if (/RTX\s*40\d{2}|RTX\s*40\b/.test(n)) return 'rtx40';
    if (/RTX\s*30\d{2}|RTX\s*30\b/.test(n)) return 'rtx30';
    if (/RTX\s*20\d{2}|GTX\s*16/.test(n)) return 'rtx20';
    if (/GTX\s*10|GTX\s*9|GT\s*10/.test(n)) return 'gtx10';
    if (/RADEON|RX\s*\d|AMD/.test(n)) return 'amd';
    if (/INTEL|ARC|IRIS|UHD/.test(n)) return 'intel';
    return null;
  }

  function isNvidia(s) { return ['rtx50', 'rtx40', 'rtx30', 'rtx20', 'gtx10'].includes(s); }

  function nvidiaVersionFromDriver(raw) {
    if (!raw) return '';
    const digits = String(raw).replace(/\D/g, '');
    if (digits.length < 5) return String(raw);
    const last5 = digits.slice(-5);
    return last5.slice(0, 3) + '.' + last5.slice(3);
  }

  function activeGpu() {
    if (!state.info || !state.info.gpus || !state.info.gpus.length) return null;
    const list = state.info.gpus;
    return list[state.gpuIdx] || list[0];
  }

  function isLaptopForSelected() {
    const gpu = activeGpu();
    const name = gpu ? gpu.name : '';
    return !!(state.info && state.info.isLaptop) || /laptop|notebook/i.test(name);
  }

  async function loadHardware() {
    const chipText = $('#titleDeviceText');
    chipText.textContent = '正在检测硬件…';
    const res = await api.getInfo();
    if (!res || !res.ok) {
      chipText.textContent = '硬件检测失败';
      toast(res && res.error ? res.error : '硬件检测失败', 'error');
      return;
    }
    state.info = res.info;
    state.driverDb = res.driverDb || {};
    const gpus = state.info.gpus || [];
    // 优先选择独立显卡作为默认项
    let idx = gpus.findIndex(g => /NVIDIA|Radeon|Arc/i.test(g.name));
    state.gpuIdx = idx >= 0 ? idx : 0;
    const gpu = activeGpu();
    state.detectedSeries = gpu ? detectSeries(gpu.name) : null;
    state.series = state.detectedSeries || 'rtx30';
    state.seriesManual = false;
    renderGpuCard();
    renderSeriesChips();
    renderDriverTable();
    updateDriverUI();
    updateTitleChip();
    renderCpuHero();
    renderHwBoost();
  }

  function updateTitleChip() {
    const gpu = activeGpu();
    if (!gpu) { $('#titleDeviceText').textContent = '未检测到显卡'; return; }
    let shortName = gpu.name
      .replace(/NVIDIA GeForce\s*/i, '')
      .replace(/AMD\s*/i, '')
      .replace(/Intel\(R\)\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (shortName.length > 26) shortName = shortName.slice(0, 25) + '…';
    const ver = isNvidia(state.series) ? nvidiaVersionFromDriver(gpu.driverVersion) : gpu.driverVersion;
    $('#titleDeviceText').textContent = shortName + (ver ? ' · ' + ver : '');
  }

  function renderGpuCard() {
    const info = state.info;
    const gpus = info.gpus || [];
    const gpu = activeGpu();
    const row = $('#gpuSelectRow');
    row.innerHTML = '';
    if (gpus.length > 1) {
      gpus.forEach((g, i) => {
        const btn = document.createElement('button');
        btn.className = 'gpu-chip' + (i === state.gpuIdx ? ' active' : '');
        btn.textContent = g.name.replace(/NVIDIA GeForce\s*/i, '').slice(0, 30);
        btn.addEventListener('click', () => {
          state.gpuIdx = i;
          state.detectedSeries = detectSeries(g.name);
          state.series = state.detectedSeries || 'rtx30';
          state.seriesManual = false;
          renderGpuCard();
          renderSeriesChips();
          renderDriverTable();
          updateDriverUI();
          updateTitleChip();
        });
        row.appendChild(btn);
      });
    }
    const pill = $('#machineTypePill');
    if (info.isLaptop) { pill.textContent = '笔记本电脑'; pill.className = 'pill hot'; }
    else { pill.textContent = '台式机'; pill.className = 'pill good'; }

    if (!gpu) {
      $('#gpuName').textContent = '未检测到显卡';
      $('#gpuMeta').innerHTML = '请确认显卡驱动已正确安装';
      return;
    }
    $('#gpuName').textContent = gpu.name;
    $('#gpuMeta').innerHTML = [
      `<span>${esc(info.cpu || '未知 CPU')}</span>`,
      `<span class="sep">·</span><span>${info.ramGb || '—'} GB 内存</span>`,
      `<span class="sep">·</span><span>${esc((info.os || 'Windows').replace(/Microsoft\s*/i, ''))}</span>`
    ].join('');

    const isNv = isNvidia(state.detectedSeries || '');
    $('#curDriver').textContent = isNv ? (nvidiaVersionFromDriver(gpu.driverVersion) || '—') : (gpu.driverVersion || '—');
    $('#curDriver').title = gpu.driverVersion || '';
    $('#curDriverDate').textContent = gpu.driverDate || '—';
    $('#curDisplay').textContent = (gpu.width && gpu.height) ? `${gpu.width}×${gpu.height} ${gpu.refresh}Hz` : '—';
    $('#curDisplay').title = (gpu.width && gpu.height) ? `${gpu.width}×${gpu.height} @ ${gpu.refresh}Hz` : '';
    $('#curVram').textContent = gpu.vramGb ? `${gpu.vramGb} GB` : '—';
  }

  function renderSeriesChips() {
    const wrap = $('#seriesChips');
    wrap.innerHTML = '';
    SERIES_ORDER.forEach(key => {
      const db = state.driverDb[key];
      if (!db) return;
      const b = document.createElement('button');
      b.className = 'series-chip' + (state.series === key ? ' active' : '');
      b.textContent = db.label.replace(' / GTX 16 系', ' / 16').replace('GTX 10 系', 'GTX 10');
      b.addEventListener('click', () => {
        state.series = key;
        state.seriesManual = true;
        renderSeriesChips();
        renderDriverTable();
        updateDriverUI();
        updateTitleChip();
      });
      wrap.appendChild(b);
    });
    const hint = $('#seriesHint');
    if (!state.detectedSeries) hint.textContent = '未能自动识别显卡系列，请手动选择对应系列';
    else if (state.seriesManual && state.series !== state.detectedSeries) hint.textContent = '已手动切换系列，推荐结果按所选系列展示';
    else hint.textContent = '已根据你的显卡自动匹配推荐版本';
  }

  function renderDriverTable() {
    const wrap = $('#driverTable');
    wrap.innerHTML = '';
    SERIES_ORDER.forEach(key => {
      const db = state.driverDb[key];
      if (!db) return;
      const row = document.createElement('div');
      row.className = 'driver-row' + (state.series === key ? ' current' : '');
      const isDetected = state.detectedSeries === key;
      row.innerHTML = `
        <div class="driver-row-left">
          <div class="driver-row-name">${esc(db.label)} ${isDetected ? '<span class="badge-reco">本机</span>' : ''}</div>
          <div class="driver-row-desc">${esc(db.tag)} · ${esc(db.note)}</div>
        </div>
        <div class="driver-row-ver">${esc(db.version)}</div>`;
      row.addEventListener('click', () => {
        state.series = key;
        state.seriesManual = true;
        renderSeriesChips();
        renderDriverTable();
        updateDriverUI();
        updateTitleChip();
        viewport.scrollTo({ top: 0, behavior: 'smooth' });
      });
      wrap.appendChild(row);
    });
  }

  function recoGradient(series) {
    if (series === 'amd') return 'linear-gradient(135deg, #ff6b6b 0%, #e0282e 55%, #a8101d 100%)';
    if (series === 'intel') return 'linear-gradient(135deg, #4f9cff 0%, #1f6feb 55%, #0b3fb0 100%)';
    if (series === 'rtx20' || series === 'gtx10') return 'linear-gradient(135deg, #5b8def 0%, #3d5ee0 50%, #2a3bb5 100%)';
    if (series === 'rtx50') return 'linear-gradient(135deg, #ff9f45 0%, #ff6a1a 46%, #e8392b 100%)';
    return 'linear-gradient(135deg, #ff9b3d 0%, #ff6a13 46%, #f0481a 100%)';
  }

  function updateDriverUI() {
    const db = state.driverDb[state.series];
    if (!db) return;
    const card = $('#recoCard');
    card.style.background = recoGradient(state.series);
    $('#recoLabel').textContent = db.label + ' · 推荐驱动';
    $('#recoTag').textContent = db.tag;
    $('#recoVersion').textContent = db.version;
    $('#recoNote').textContent = db.note;
    const warnEl = $('#recoWarn');
    if (db.warning) { warnEl.style.display = 'inline-flex'; warnEl.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" style="flex:none;margin-top:2px"><path d="M12 8v5m0 3.5v.5M12 3 2 21h20L12 3Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${esc(db.warning)}</span>`; }
    else { warnEl.style.display = 'none'; }
    const backupEl = $('#btnBackupDriver');
    if (db.backup) {
      backupEl.style.display = 'inline';
      $('#recoBackup').textContent = db.backup;
      backupEl.dataset.backup = db.backup;
    } else {
      backupEl.style.display = 'none';
    }
    // 没有可解析的数字版本时，禁用自动下载
    const numeric = /^\d{3}\.\d{2}$/.test(db.version);
    $('#btnDownloadInstall').querySelector('span').textContent = numeric ? '下载并清洁安装' : '前往官网下载';
    refreshDriverButtons();
    const detailBtn = $('#btnOpenDetail');
    detailBtn.textContent = numeric && db.detailUrl && db.detailUrl.includes('/details/') ? '官网详情页' : '打开官网';
  }

  function refreshDriverButtons() {
    const db = state.driverDb[state.series];
    const numeric = !!(db && /^\d{3}\.\d{2}$/.test(db.version));
    const busy = state.download.busy || state.cleanInstall.busy;
    $('#btnDownloadInstall').disabled = !numeric || busy;
    $('#btnDownloadOnly').disabled = !numeric || busy;
    const pickBtn = $('#btnPickInstaller');
    if (pickBtn) pickBtn.disabled = state.cleanInstall.busy;
    const dduBtn = $('#btnDdu');
    if (dduBtn) dduBtn.disabled = state.cleanInstall.busy;
  }

  function setDownloadUI(visible, statusText, percent) {
    const area = $('#downloadArea');
    area.style.display = visible ? 'block' : 'none';
    if (statusText != null) $('#downloadStatus').textContent = statusText;
    if (percent != null) {
      $('#downloadFill').style.width = Math.max(0, Math.min(100, percent)) + '%';
      $('#downloadPercent').textContent = Math.round(percent) + '%';
    }
  }

  function setDownloadBusy(busy) {
    state.download.busy = busy;
    $('#btnCancelDownload').style.display = busy ? 'inline-flex' : 'none';
    refreshDriverButtons();
  }

  const CLEAN_STEP_ORDER = { prepare: 0, extract: 0, elevate: 0, clean: 1, install: 2, finish: 3, done: 3 };
  function renderCleanInstall(p) {
    if (!p) return;
    const area = $('#cleanInstallArea');
    area.style.display = 'block';
    area.classList.toggle('done', p.status === 'done');
    area.classList.toggle('error', p.status === 'error' || p.status === 'cancelled');
    area.classList.toggle('paused', p.status === 'paused');
    area.classList.toggle('cancelled', p.status === 'cancelled');
    const status = p.status || 'running';
    const title = status === 'done' ? '清洁安装完成'
      : (status === 'paused' ? '安装已暂停'
        : (status === 'cancelled' ? '已取消清洁安装' : (status === 'error' ? '清洁安装未完成' : '正在后台自动清洁安装')));
    $('#ciTitle').textContent = title;
    const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
    $('#ciPercent').textContent = Math.round(pct) + '%';
    $('#ciFill').style.width = pct + '%';
    $('#ciMessage').textContent = p.message || '正在处理…';
    const stepIdx = CLEAN_STEP_ORDER[p.stage];
    const resumeFrom = Number(p.resumeFrom) || 0;
    const effStep = stepIdx != null ? stepIdx : (resumeFrom >= 42 ? 2 : (resumeFrom >= 21 ? 1 : 0));
    const order = ['prepare', 'clean', 'install', 'finish'];
    const activeOrder = (status === 'running' && effStep != null) ? effStep : -1;
    $('#ciSteps').querySelectorAll('.ci-step').forEach((el) => {
      const idx = order.indexOf(el.dataset.step);
      let cls = 'ci-step';
      if (status === 'done') cls += ' done';
      else if (idx < activeOrder) cls += ' done';
      else if (idx === activeOrder) cls += ' active';
      else if ((status === 'error' || status === 'cancelled' || status === 'paused') && idx === effStep) cls += ' active';
      el.className = cls;
    });
    const canResume = p.canResume === true;
    const showActions = canResume && (status === 'error' || status === 'paused');
    const note = $('#ciNote');
    if (status === 'done') note.textContent = p.needsReboot
      ? '驱动已安装成功，现在重启电脑即可生效；重启后回到这里点击“重新检测”确认驱动版本。'
      : '建议现在重启电脑；重启后回到这里点击“重新检测”确认驱动版本。';
    else if (status === 'cancelled') note.textContent = '未开始安装。可以重新点击“下载并清洁安装”或“选择本地安装包”再试。';
    else if (status === 'paused') note.textContent = `已暂停在 ${Math.round(resumeFrom || pct)}%，安装包与进度都已保留。点击“继续安装”将直接接着安装，不会重新下载。`;
    else if (status === 'error') note.textContent = canResume
      ? '安装包与断点已保存在本机，关闭软件后再次打开也可继续安装。' + (p.logDir ? '诊断日志：' + p.logDir : '')
      : ((p.logDir ? '诊断日志：' + p.logDir + '；' : '') + '可以重启电脑后重试，或用下方“启动 DDU 彻底卸载”清理残留后再安装。');
    else note.textContent = '全程后台自动完成，无需点击安装向导；安装结束后请重启电脑。';
    const spinner = $('#ciSpinner');
    if (spinner) spinner.style.display = status === 'running' ? 'inline-block' : 'none';
    const actions = $('#ciActions');
    if (actions) {
      actions.style.display = showActions ? 'flex' : 'none';
      const resumeBtn = $('#btnResumeInstall');
      const pauseBtn = $('#btnPauseInstall');
      const dropBtn = $('#btnDropInstall');
      if (resumeBtn) { resumeBtn.style.display = showActions ? 'inline-flex' : 'none'; resumeBtn.disabled = !!state.cleanInstall.busy; }
      if (pauseBtn) { pauseBtn.style.display = (status === 'error' && canResume) ? 'inline-flex' : 'none'; pauseBtn.disabled = !!state.cleanInstall.busy; }
      if (dropBtn) { dropBtn.style.display = showActions ? 'inline-flex' : 'none'; dropBtn.disabled = !!state.cleanInstall.busy; }
    }
  }

  function applyCleanInstallState(p) {
    if (!p) return;
    state.cleanInstall.last = p;
    state.cleanInstall.busy = p.status === 'running';
    refreshDriverButtons();
    renderCleanInstall(p);
  }

  api.onDownloadProgress((p) => {
    if (!p || p.id !== state.download.id) return;
    if (p.status === 'connecting') {
      if (p.resuming && p.received > 0) {
        const total = p.total ? ' / ' + fmtBytes(p.total) : '';
        setDownloadUI(true, `发现未完成的下载 · 正在续传 ${state.download.version} 驱动（已下载 ${fmtBytes(p.received)}${total}）…`, p.percent || 0);
      } else {
        setDownloadUI(true, '正在连接 NVIDIA 下载服务器…', 0);
      }
    } else if (p.status === 'downloading') {
      const recv = p.received ? fmtBytes(p.received) : '';
      const total = p.total ? ' / ' + fmtBytes(p.total) : '';
      const verb = p.resuming ? '正在续传' : '正在下载';
      setDownloadUI(true, `${verb} ${state.download.version} 驱动${recv ? ' · ' + recv + total : ''}`, p.percent || 0);
    } else if (p.status === 'done') {
      setDownloadUI(true, p.cached ? '检测到已下载的完整安装包，已跳过下载，正在校验…' : '下载完成，正在校验…', 100);
    } else if (p.status === 'cancelled') {
      if (p.received > 0) {
        const total = p.total ? ' / ' + fmtBytes(p.total) : '';
        setDownloadUI(true, `已暂停下载 · 已保留 ${fmtBytes(p.received)}${total}，再次点击将从断点继续`, p.percent || 0);
      } else {
        setDownloadUI(true, '已暂停下载', p.percent || 0);
      }
    } else if (p.status === 'error') {
      if (p.canResume && p.received > 0) {
        const total = p.total ? ' / ' + fmtBytes(p.total) : '';
        setDownloadUI(true, `下载中断 · 已保留 ${fmtBytes(p.received)}${total}，再次点击将从断点继续`, p.percent || 0);
      } else {
        setDownloadUI(true, '下载失败：' + (p.error || '网络错误'), 0);
      }
    }
  });

  async function startDownload(mode, versionOverride) {
    if (state.download.busy || state.cleanInstall.busy) return;
    const db = state.driverDb[state.series];
    if (!db) return;
    const version = versionOverride || db.version;
    if (!/^\d{3}\.\d{2}$/.test(version)) {
      api.openExternal(db.detailUrl);
      return;
    }
    const id = 'dl-' + Date.now();
    state.download.id = id;
    state.download.mode = mode;
    state.download.version = version;
    state.download.path = null;
    setDownloadBusy(true);
    setDownloadUI(true, `正在连接 NVIDIA 下载服务器（${version}）…`, 0);
    let res;
    try {
      res = await api.downloadDriver({ id, version, laptop: isLaptopForSelected() });
    } catch (err) {
      res = { ok: false, error: (err && err.message) || '驱动下载失败' };
    }
    setDownloadBusy(false);
    if (res && res.cancelled) {
      // 用户主动暂停下载：进度由 cancelled 事件保留，不弹失败提示
      return;
    }
    if (!res || !res.ok) {
      const pct = res && res.total ? Math.min(99, (res.received || 0) / res.total * 100) : 0;
      setDownloadUI(true, res && res.error ? res.error : '下载失败', pct);
      toast((res && res.error) || '驱动下载失败', 'error');
      openModal({
        icon: '!',
        title: '自动下载未成功',
        sub: version + ' 驱动直链可能暂不可用',
        html: `<div>已为你保留官网入口，打开后按显卡型号搜索 <b>${esc(version)}</b> 即可手动下载。也可以点击“选择本地安装包”加载已下载好的 .exe 文件。</div>`,
        actions: [
          { label: '关闭', cls: 'btn-soft' },
          { label: '打开官网', cls: 'btn-primary', onClick: () => api.openExternal(db.detailUrl) }
        ]
      });
      return;
    }
    state.download.path = res.path;
    if (res.cached) {
      setDownloadUI(true, `检测到已下载的完整安装包，已跳过下载 · ${fmtBytes(res.size)} · 已保存在下载文件夹`, 100);
      toast(`${version} 安装包已存在，直接复用，无需重新下载`, 'success');
    } else if (res.resumedFrom > 0) {
      setDownloadUI(true, `断点续传完成 · ${fmtBytes(res.size)} · 已保存到下载文件夹`, 100);
      toast(`${version} 驱动续传完成`, 'success');
    } else {
      setDownloadUI(true, `下载完成 · ${fmtBytes(res.size)} · 已保存到下载文件夹`, 100);
      toast(`${version} 驱动下载完成`, 'success');
    }
    if (mode === 'install') {
      await runCleanInstall(res.path);
    }
  }

  api.onInstallProgress((p) => {
    if (!p) return;
    applyCleanInstallState(p);
    if (p.status === 'done') {
      toast('清洁安装完成，请重启电脑', 'success');
    } else if (p.status === 'error') {
      toast(p.message || '清洁安装未完成', 'error');
    }
  });

  async function syncCleanInstallState() {
    if (!api.getInstallState) return;
    try {
      const r = await api.getInstallState();
      if (r && r.ok && r.state) applyCleanInstallState(r.state);
    } catch (_) {}
  }

  async function runCleanInstall(path) {
    if (state.cleanInstall.busy) {
      toast('已有清洁安装任务正在后台进行，请等待完成', 'info');
      return;
    }
    state.cleanInstall.busy = true;
    refreshDriverButtons();
    setDownloadUI(false);
    renderCleanInstall({ status: 'running', stage: 'prepare', percent: 2, message: '正在准备清洁安装环境…' });
    let res;
    try {
      res = await api.cleanInstall({ path });
    } catch (err) {
      res = { ok: false, error: (err && err.message) || '启动清洁安装失败' };
    }
    if (!res || !res.ok) {
      const cancelled = !!(res && res.cancelled);
      const msg = cancelled ? '已取消管理员授权，未开始安装' : ((res && res.error) || '启动清洁安装失败');
      const cur = state.cleanInstall.last;
      if (!cur || cur.status === 'running' || cur.status === 'paused' || cur.status === 'done') {
        applyCleanInstallState({ status: cancelled ? 'cancelled' : 'error', stage: 'error', percent: 0, message: msg, canResume: false });
      }
      if (!cancelled) toast(msg, 'error');
      return;
    }
    // 成功后由 driver:installProgress 事件持续驱动进度；兜底设置一次运行态
    if (state.cleanInstall.last && state.cleanInstall.last.status !== 'running') {
      applyCleanInstallState({ status: 'running', stage: 'extract', percent: 12, message: '已获得管理员权限，正在解压 NVIDIA 驱动安装包…' });
    }
  }

  $('#btnRefreshDriver').addEventListener('click', async () => { await loadHardware(); toast('硬件信息已重新检测'); });
  $('#btnDownloadInstall').addEventListener('click', () => startDownload('install'));
  $('#btnDownloadOnly').addEventListener('click', () => startDownload('download'));
  $('#btnCancelDownload').addEventListener('click', async () => {
    if (state.download.id) await api.cancelDownload(state.download.id);
    setDownloadBusy(false);
  });
  $('#btnPauseInstall').addEventListener('click', async () => {
    if (state.cleanInstall.busy) return;
    let r;
    try { r = await api.pauseInstall(); } catch (err) { r = { ok: false, error: (err && err.message) || '暂停失败' }; }
    if (r && r.ok && r.state) {
      applyCleanInstallState(r.state);
      toast('已暂停，安装包和进度都已保留，可随时点击“继续安装”', 'success');
    } else {
      toast((r && r.error) || '暂停安装任务失败', 'error');
    }
  });
  $('#btnResumeInstall').addEventListener('click', async () => {
    if (state.cleanInstall.busy) return;
    state.cleanInstall.busy = true;
    refreshDriverButtons();
    const cur = state.cleanInstall.last;
    if (cur) renderCleanInstall(cur);
    let res;
    try { res = await api.resumeInstall(); } catch (err) { res = { ok: false, error: (err && err.message) || '继续安装失败' }; }
    if (res && res.state) {
      applyCleanInstallState(res.state);
    } else if (res && res.ok) {
      const from = res.resumedFrom || 0;
      if (!state.cleanInstall.last || state.cleanInstall.last.status !== 'running') {
        applyCleanInstallState({ status: 'running', stage: 'extract', percent: Math.max(12, from), message: `正在继续安装（从 ${from}% 接着安装，复用本地安装包，不会重新下载）…`, canResume: true, resumeFrom: from });
      }
      toast('已复用本地安装包继续安装，不会重新下载', 'success');
      return;
    }
    if (!res || !res.ok) {
      if (res && res.cancelled) toast(res.error || '已取消管理员授权，进度仍保留，可再次继续安装', 'info');
      else toast((res && res.error) || '继续安装失败', 'error');
    }
  });
  $('#btnDropInstall').addEventListener('click', async () => {
    if (state.cleanInstall.busy) return;
    let r;
    try { r = await api.discardInstall(); } catch (err) { r = { ok: false, error: (err && err.message) || '操作失败' }; }
    if (!r || !r.ok) {
      toast((r && r.error) || '放弃任务失败', 'error');
      return;
    }
    state.cleanInstall.last = null;
    state.cleanInstall.busy = false;
    refreshDriverButtons();
    const area = $('#cleanInstallArea');
    if (area) area.style.display = 'none';
    toast('已放弃本次暂停任务，已下载的安装包仍保留在下载文件夹', 'success');
  });
  $('#btnPickInstaller').addEventListener('click', async () => {
    if (state.cleanInstall.busy) return;
    const res = await api.pickInstaller();
    if (!res || !res.ok) return;
    openModal({
      icon: '?',
      title: '使用这个安装包后台清洁安装？',
      sub: res.path,
      html: `<div>将自动以后台静默方式清理旧驱动配置并安装新驱动，全过程在软件内进度条显示，<b>不需要自己点安装向导</b>。<br><br>启动时会弹出一次 UAC，请点击“是”；安装完成后重启电脑即可。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '开始自动安装', cls: 'btn-primary', onClick: () => runCleanInstall(res.path) }
      ]
    });
  });
  $('#btnOpenDetail').addEventListener('click', () => {
    const db = state.driverDb[state.series];
    if (db && db.detailUrl) api.openExternal(db.detailUrl);
  });
  $('#btnBackupDriver').addEventListener('click', () => {
    const db = state.driverDb[state.series];
    if (!db || !db.backup) return;
    openModal({
      icon: '↺',
      title: `备用版本 ${db.backup}`,
      sub: db.label,
      html: `<div>${esc(db.backup)} 是 ${esc(db.label)} 的备用稳定版，如果 ${esc(db.version)} 在你的机器上表现不理想，可以下载备用版本后手动清洁安装。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '下载备用版本', cls: 'btn-primary', onClick: () => startDownload('download', db.backup) }
      ]
    });
  });
  $('#btnDdu').addEventListener('click', () => {
    openModal({
      icon: '!',
      title: '启动 DDU 彻底卸载显卡驱动',
      sub: 'Display Driver Uninstaller',
      html: `<div>DDU 会彻底清除 NVIDIA 驱动与残留配置，适合换卡或驱动反复安装失败时使用。<br><br><b>建议：</b>先下载好新驱动安装包；启动 DDU 后选择“清除并重启”，电脑重启后再安装新驱动。部分情况需进入安全模式。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '启动 DDU', cls: 'btn-primary', onClick: async () => {
          const r = await api.launchDdu();
          if (r && r.ok) toast('DDU 已启动（需在 UAC 中允许）', 'success');
          else toast((r && r.error) || '启动 DDU 失败', 'error');
        } }
      ]
    });
  });

  // ------------------------------------------------------------------
  // Filter page
  // ------------------------------------------------------------------
  const FILTER_PRESETS = [
    {
      key: 'fps', name: '仿 FPS', sub: '卓威风格', tag: '主力推荐',
      desc: '提亮暗部 + 冷色高对比，阴影里的敌人更清楚',
      swatch: 'linear-gradient(135deg, #ffc16b, #ff6a1a 55%, #c9341a)',
      params: { brightness: 51, contrast: 57, gamma: 54, saturation: 58, sharpness: 42, temperature: 7200 }
    },
    {
      key: 'shadow', name: '三角洲 · 暗部增强', sub: '烽火地带清角落', tag: '',
      desc: '重点抬升暗部伽马，室内与阴影不再一团黑',
      swatch: 'linear-gradient(135deg, #8f9cff, #3a4bd6 60%, #1d2470)',
      params: { brightness: 54, contrast: 52, gamma: 60, saturation: 52, sharpness: 35, temperature: 6500 }
    },
    {
      key: 'bright', name: '三角洲 · 高亮竞技', sub: '大战场找人', tag: '',
      desc: '更高对比和锐度，远距离人物轮廓更突出',
      swatch: 'linear-gradient(135deg, #ffe27a, #ffab2e 55%, #e0731d)',
      params: { brightness: 48, contrast: 60, gamma: 50, saturation: 60, sharpness: 48, temperature: 7000 }
    },
    {
      key: 'eye', name: '护眼均衡', sub: '长时间作战', tag: '',
      desc: '暖色温低刺激，降低长时间游戏的视觉疲劳',
      swatch: 'linear-gradient(135deg, #c2e0b4, #6aa77a 60%, #3f7255)',
      params: { brightness: 50, contrast: 50, gamma: 52, saturation: 48, sharpness: 25, temperature: 5800 }
    }
  ];

  const SLIDER_DEFS = [
    { key: 'brightness', name: '亮度', min: 35, max: 65, step: 1, hint: '50 为原始亮度，越高画面越亮', unit: '' },
    { key: 'contrast', name: '对比度', min: 35, max: 65, step: 1, hint: '拉开明暗层次，适度提高更通透', unit: '' },
    { key: 'gamma', name: '伽马', min: 35, max: 65, step: 1, hint: '抬升暗部细节，对看清角落很关键', unit: '' },
    { key: 'saturation', name: '饱和度', min: 0, max: 100, step: 1, hint: '色彩浓度 · 用于预览与导出参数', unit: '' },
    { key: 'sharpness', name: '锐化', min: 0, max: 100, step: 1, hint: '边缘清晰度 · 用于预览与导出参数', unit: '' },
    { key: 'temperature', name: '色温', min: 4500, max: 8500, step: 100, hint: '越低越暖，越高越冷（K）', unit: 'K' }
  ];

  const FILTER_PARAMS_DEFAULT = { brightness: 50, contrast: 50, gamma: 50, saturation: 55, sharpness: 35, temperature: 6500 };

  function normalizePreset(p, forceCustom) {
    const key = p.key || p.id || ('p-' + Math.random().toString(36).slice(2));
    const source = p.curves ? 'icc' : 'param';
    const swatch = p.swatch || (p.curves
      ? 'linear-gradient(135deg, #a9c7ff, #5a7df5 55%, #24308f)'
      : 'linear-gradient(135deg, #d7deee, #8d9cc4 60%, #5a668c)');
    return {
      key,
      id: p.id || key,
      builtin: !!p.builtin,
      custom: forceCustom !== undefined ? forceCustom : !!p.custom,
      source,
      name: p.name || '未命名预设',
      sub: p.sub || '',
      desc: p.desc || '',
      tag: p.tag || (p.curves ? 'ICC' : ''),
      swatch,
      params: { ...FILTER_PARAMS_DEFAULT, ...(p.params || {}) },
      curves: p.curves ? { r: p.curves.r.slice(), g: p.curves.g.slice(), b: p.curves.b.slice() } : null
    };
  }

  async function loadFilterPresets() {
    let extraBuiltin = [];
    let custom = [];
    try {
      const res = await api.getFilterPresets();
      if (res && res.ok) { extraBuiltin = res.builtin || []; custom = res.custom || []; }
    } catch (e) { /* ignore */ }
    state.filter.presets = [
      ...FILTER_PRESETS.map(p => normalizePreset(p, false)),
      ...extraBuiltin.map(p => normalizePreset(p, false)),
      ...custom.map(p => ({ ...normalizePreset(p, true), id: p.id }))
    ];
    state.filter.customPresets = custom.map(p => ({ ...normalizePreset(p, true), id: p.id }));
  }

  function syncCustomPresets(customList) {
    state.filter.customPresets = (customList || []).map(p => ({ ...normalizePreset(p, true), id: p.id }));
    const builtins = state.filter.presets.filter(p => !p.custom);
    state.filter.presets = [...builtins, ...state.filter.customPresets];
    renderFilterPresets();
  }

  function currentPreset() {
    return state.filter.presets.find(p => p.key === state.filter.key) || state.filter.presets[0] || FILTER_PRESETS[0];
  }

  function renderFilterPresets() {
    const wrap = $('#filterPresets');
    wrap.innerHTML = '';
    state.filter.presets.forEach(p => {
      const el = document.createElement('div');
      el.className = 'preset-item' + (p.key === state.filter.key ? ' active' : '') + (p.custom ? ' has-del' : '');
      el.dataset.key = p.key;
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      const tagText = p.custom ? '我的' : (p.tag || (p.curves ? 'ICC' : ''));
      const tagClass = p.custom ? 'mine' : (p.curves ? 'icc' : '');
      el.innerHTML = `
        <div class="preset-swatch" style="background:${p.swatch}"></div>
        <div class="preset-info">
          <div class="preset-name">${esc(p.name)} ${tagText ? `<span class="preset-mini-tag ${tagClass}">${esc(tagText)}</span>` : ''}</div>
          <div class="preset-desc">${esc(p.sub)}${p.desc ? ' · ' + esc(p.desc) : ''}</div>
        </div>
        ${p.custom ? '<button class="preset-del" title="删除这个自定义预设" aria-label="删除">×</button>' : ''}`;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.preset-del')) return;
        selectFilterPreset(p.key);
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectFilterPreset(p.key); }
      });
      const del = el.querySelector('.preset-del');
      if (del) del.addEventListener('click', (e) => { e.stopPropagation(); confirmDeletePreset(p); });
      wrap.appendChild(el);
    });
  }

  function renderSliders() {
    const wrap = $('#filterSliders');
    if (!wrap.children.length) {
      SLIDER_DEFS.forEach(def => {
        const row = document.createElement('div');
        row.className = 'slider-row';
        row.innerHTML = `
          <div class="slider-top">
            <span class="slider-name">${esc(def.name)}</span>
            <span class="slider-val" id="val-${def.key}">—</span>
          </div>
          <input type="range" id="slider-${def.key}" min="${def.min}" max="${def.max}" step="${def.step}" />
          <div class="slider-hint">${esc(def.hint)}</div>`;
        wrap.appendChild(row);
        const input = row.querySelector('input');
        input.addEventListener('input', () => {
          if (state.filter.curves) return;
          state.filter.params[def.key] = Number(input.value);
          state.filter.dirtyCustom = true;
          updateSliderValues();
          updatePreview();
        });
      });
    }
    updateSliderValues();
  }

  function updateSliderValues() {
    const p = state.filter.params;
    const locked = !!state.filter.curves;
    SLIDER_DEFS.forEach(def => {
      const input = $('#slider-' + def.key);
      const val = $('#val-' + def.key);
      if (!input) return;
      input.value = p[def.key];
      input.disabled = locked;
      const row = input.closest('.slider-row');
      if (row) row.classList.toggle('locked', locked);
      val.textContent = p[def.key] + (def.unit || '');
    });
    const banner = $('#iccBanner');
    if (banner) banner.style.display = locked ? 'flex' : 'none';
  }

  function setSvgCurves(curves) {
    const norm = arr => arr.map(v => (v / 65535).toFixed(4)).join(' ');
    const r = $('#svfR'), g = $('#svfG'), b = $('#svfB');
    if (!r || !g || !b) return;
    r.setAttribute('tableValues', norm(curves.r));
    g.setAttribute('tableValues', norm(curves.g));
    b.setAttribute('tableValues', norm(curves.b));
  }

  function updatePreview() {
    const p = state.filter.params;
    const scene = $('#previewScene');
    const tint = $('#previewTint');
    const preset = currentPreset();
    if (state.filter.curves) {
      setSvgCurves(state.filter.curves);
      scene.style.filter = 'url(#curvePreviewFilter)';
      tint.style.opacity = '0';
      $('#previewBadge').textContent = state.filter.dirtyCustom ? `${preset.name} · 已微调` : `${preset.name} · ICC 原生曲线`;
      return;
    }
    const gammaBoost = 1 + (p.gamma - 50) * 0.007;
    const brightness = Math.max(0.3, (p.brightness / 50) * gammaBoost);
    const contrast = Math.max(0.3, p.contrast / 50);
    const saturation = Math.max(0, p.saturation / 50);
    scene.style.filter = `brightness(${brightness.toFixed(3)}) contrast(${contrast.toFixed(3)}) saturate(${saturation.toFixed(3)})`;
    if (p.temperature > 6500) {
      const alpha = Math.min(0.55, ((p.temperature - 6500) / 2000) * 0.42);
      tint.style.background = `rgba(90, 150, 255, ${alpha.toFixed(3)})`;
      tint.style.opacity = '1';
    } else if (p.temperature < 6500) {
      const alpha = Math.min(0.55, ((6500 - p.temperature) / 2000) * 0.45);
      tint.style.background = `rgba(255, 150, 70, ${alpha.toFixed(3)})`;
      tint.style.opacity = '1';
    } else {
      tint.style.opacity = '0';
    }
    $('#previewBadge').textContent = state.filter.dirtyCustom ? `${preset.name} · 已微调` : `${preset.name} · ${preset.sub}`;
  }

  function selectFilterPreset(key) {
    const p = state.filter.presets.find(x => x.key === key);
    if (!p) return;
    state.filter.key = p.key;
    state.filter.params = { ...p.params };
    state.filter.curves = p.curves ? { r: p.curves.r.slice(), g: p.curves.g.slice(), b: p.curves.b.slice() } : null;
    state.filter.dirtyCustom = false;
    $$('.preset-item').forEach(el => el.classList.toggle('active', el.dataset.key === p.key));
    updateSliderValues();
    updatePreview();
  }

  function filterExportText() {
    const p = state.filter.params;
    const preset = currentPreset();
    const lines = [`【清约调试 OS 滤镜参数 · ${preset.name}（${preset.sub}）】`];
    if (state.filter.curves) {
      lines.push('模式：ICC 精确曲线（R/G/B 各 256 点 LUT，直接写入显卡）');
      lines.push('共享此滤镜请点击「分享当前预设」生成分享码');
    } else {
      lines.push(`亮度：${p.brightness}`, `对比度：${p.contrast}`, `伽马：${p.gamma}`, `色温：${p.temperature}K`,
        `饱和度：${p.saturation}（NVIDIA App 预览/导出参考）`, `锐化：${p.sharpness}（NVIDIA App 预览/导出参考）`);
    }
    return lines.join('\n');
  }

  function buildShareCode() {
    const preset = currentPreset();
    const payload = {
      format: 'framex-filter', version: 1,
      name: preset.name,
      sub: state.filter.dirtyCustom ? '自定义微调' : preset.sub,
      desc: preset.desc || '',
      params: { ...state.filter.params }
    };
    if (state.filter.curves) payload.curves = state.filter.curves;
    const json = JSON.stringify(payload);
    return 'QINGYUE-PRESET-V1:' + btoa(unescape(encodeURIComponent(json)));
  }

  function openSavePresetModal() {
    const preset = currentPreset();
    const defaultName = state.filter.dirtyCustom
      ? `${preset.name} 改`
      : (preset.custom ? `${preset.name} 副本` : `${preset.name} · 我的`);
    openModal({
      icon: '★',
      title: '保存为我的预设',
      sub: '保存后可在左侧列表一键应用，也能分享给朋友',
      html: `<input class="modal-input" id="presetNameInput" maxlength="24" placeholder="预设名称" value="${esc(defaultName)}" />
        <textarea class="modal-input" id="presetDescInput" maxlength="120" rows="2" placeholder="一句话描述（可选，如：暗部更亮，适合宿舍灯）">${esc(preset.desc || '')}</textarea>
        <div class="modal-hint">将保存当前 6 项参数${state.filter.curves ? '与 ICC 精确曲线' : ''}，存放在本机用户数据目录。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '保存预设', cls: 'btn-primary', onClick: saveCurrentAsPreset }
      ]
    });
  }

  async function saveCurrentAsPreset() {
    const name = ($('#presetNameInput') && $('#presetNameInput').value || '').trim();
    const desc = ($('#presetDescInput') && $('#presetDescInput').value || '').trim();
    if (!name) { toast('请填写预设名称', 'error'); return; }
    const payload = {
      name, desc,
      sub: state.filter.curves ? 'ICC 曲线 · 我的预设' : '参数预设 · 我的预设',
      tag: '我的',
      params: { ...state.filter.params },
      curves: state.filter.curves || undefined
    };
    const res = await api.saveFilterPreset(payload);
    if (res && res.ok) {
      syncCustomPresets(res.custom);
      selectFilterPreset(res.preset.id);
      toast(`已保存预设「${res.preset.name}」`, 'success');
    } else {
      toast((res && res.error) || '保存失败', 'error');
    }
  }

  function promptSaveDraft(draft) {
    const isIcc = !!draft.curves;
    openModal({
      icon: '↓',
      title: '导入他人预设',
      sub: '确认后会保存到左侧「我的预设」列表',
      html: `<div class="draft-info">
          <span class="draft-chip ${isIcc ? 'icc' : ''}">${isIcc ? 'ICC 精确曲线 · 256×3 点' : '参数预设 · 6 项'}</span>
          <span class="draft-chip">${esc(draft.sub || '导入')}</span>
        </div>
        <input class="modal-input" id="presetNameInput" maxlength="24" placeholder="预设名称" value="${esc(draft.name || '导入的预设')}" />
        <textarea class="modal-input" id="presetDescInput" maxlength="120" rows="2" placeholder="一句话描述（可选）">${esc(draft.desc || '')}</textarea>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '保存到我的预设', cls: 'btn-primary', onClick: async () => {
          const name = (($('#presetNameInput') && $('#presetNameInput').value) || '').trim() || draft.name || '导入的预设';
          const desc = (($('#presetDescInput') && $('#presetDescInput').value) || '').trim() || draft.desc || '';
          const res = await api.saveFilterPreset({ ...draft, name, desc });
          if (res && res.ok) {
            syncCustomPresets(res.custom);
            selectFilterPreset(res.preset.id);
            toast(`已添加预设「${res.preset.name}」`, 'success');
          } else {
            toast((res && res.error) || '保存失败', 'error');
          }
        } }
      ]
    });
  }

  async function importPresetFromFile() {
    const res = await api.importFilterFile();
    if (!res || res.cancelled) return;
    if (res.ok) promptSaveDraft(res.draft);
    else toast((res && res.error) || '导入失败', 'error');
  }

  function openAddPresetModal() {
    openModal({
      icon: '＋',
      title: '添加他人调好的预设',
      sub: '支持分享码、JSON 预设文件，也能直接读取 .icc 色彩配置',
      html: `<textarea class="modal-input" id="importPresetText" rows="5" placeholder="粘贴好友发来的 QINGYUE-PRESET-V1:... 分享码，或 JSON 预设内容"></textarea>
        <div class="import-or">或者从文件导入</div>
        <div class="modal-hint">支持：① 清约调试 OS 分享码 / JSON 预设（.txt、.json，兼容旧版 FRAMEX-PRESET-V1 分享码）；② ICC / ICM 色彩配置文件（自动提取 256 点 RGB 曲线，生成精确 LUT 预设）。导入后会保存到本机「我的预设」，可随时删除。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '从文件选择…', cls: 'btn-soft', onClick: importPresetFromFile },
        { label: '解析并保存', cls: 'btn-primary', onClick: async () => {
          const box = $('#importPresetText');
          const text = box ? box.value : '';
          if (!text.trim()) { toast('请先粘贴分享码或 JSON 预设', 'error'); return; }
          const res = await api.importFilterText(text);
          if (res && res.ok) promptSaveDraft(res.draft);
          else toast((res && res.error) || '无法解析该预设', 'error');
        } }
      ]
    });
  }

  function confirmDeletePreset(p) {
    openModal({
      icon: '×',
      title: `删除预设「${p.name}」？`,
      sub: '仅删除本机保存的自定义预设，不影响内置预设',
      html: '<div>删除后无法恢复；如需保留，可先选中它并点击「分享当前预设」备份分享码。</div>',
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '删除', cls: 'btn-primary', onClick: async () => {
          const res = await api.deleteFilterPreset(p.id);
          if (res && res.ok) {
            const wasActive = state.filter.key === p.key;
            syncCustomPresets(res.custom);
            if (wasActive) selectFilterPreset('fps');
            toast('已删除自定义预设');
          } else {
            toast((res && res.error) || '删除失败', 'error');
          }
        } }
      ]
    });
  }

  $('#btnApplyFilter').addEventListener('click', async () => {
    const btn = $('#btnApplyFilter');
    btn.disabled = true;
    const payload = { ...state.filter.params };
    if (state.filter.curves) payload.curves = state.filter.curves;
    const res = await api.applyFilter(payload);
    btn.disabled = false;
    if (res && res.ok) toast(res.message || '滤镜已应用到屏幕', 'success');
    else toast((res && res.error) || '应用滤镜失败', 'error');
  });
  $('#btnResetFilter').addEventListener('click', () => {
    selectFilterPreset(state.filter.key);
    toast('已恢复本预设默认值');
  });
  $('#btnResetScreen').addEventListener('click', async () => {
    const res = await api.resetFilter();
    if (res && res.ok) toast('屏幕色彩已还原为默认', 'success');
    else toast((res && res.error) || '还原失败', 'error');
  });
  $('#btnCopyFilter').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(filterExportText());
      toast('滤镜参数已复制到剪贴板', 'success');
    } catch (e) {
      toast('复制失败，请检查剪贴板权限', 'error');
    }
  });
  $('#btnAddPreset').addEventListener('click', openAddPresetModal);
  $('#btnSavePreset').addEventListener('click', openSavePresetModal);
  $('#btnShareFilter').addEventListener('click', () => {
    const code = buildShareCode();
    openModal({
      icon: '↗',
      title: '分享当前滤镜预设',
      sub: '把分享码发给朋友，对方点「添加他人预设」粘贴即可导入',
      html: `<textarea class="share-code" id="shareCodeBox" readonly>${esc(code)}</textarea>
        <div class="modal-hint">分享码包含预设名称、描述、当前 6 项参数${state.filter.curves ? '与 768 点 ICC 精确曲线' : ''}，对方导入后可直接复用。</div>`,
      actions: [
        { label: '关闭', cls: 'btn-soft' },
        { label: '复制分享码', cls: 'btn-primary', closeAfter: false, onClick: async () => {
          try {
            await navigator.clipboard.writeText(code);
            toast('分享码已复制', 'success');
          } catch (e) {
            const box = $('#shareCodeBox');
            if (box) { box.select(); document.execCommand('copy'); toast('分享码已复制', 'success'); }
          }
        } }
      ]
    });
  });
  $('#btnCurveToParams').addEventListener('click', () => {
    if (!state.filter.curves) return;
    state.filter.curves = null;
    state.filter.dirtyCustom = true;
    updateSliderValues();
    updatePreview();
    toast('已切换为参数微调模式，可拖动滑块调节');
  });

  // ------------------------------------------------------------------
  // Optimize page
  // ------------------------------------------------------------------
  const OPT_ICON = {
    gamepad: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M7 8h10a4 4 0 0 1 4 4l-.8 4.2a2.4 2.4 0 0 1-4.2 1.1L14.5 16h-5L8 17.3a2.4 2.4 0 0 1-4.2-1.1L3 12a4 4 0 0 1 4-4Z" stroke="currentColor" stroke-width="1.8"/><path d="M7.5 11v2.4M6.3 12.2h2.4M15.5 11.7h.01M17.3 13.1h.01" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    video: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="13" height="14" rx="2.5" stroke="currentColor" stroke-width="1.8"/><path d="M16 10.2 21 7.5v9L16 13.8" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 9.5v5M5.8 12h4.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    gpu: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="3" y="6" width="18" height="12" rx="2.5" stroke="currentColor" stroke-width="1.8"/><circle cx="9.5" cy="12" r="2.5" stroke="currentColor" stroke-width="1.8"/><circle cx="16.5" cy="12" r="1.3" fill="currentColor"/></svg>',
    bolt: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M13 2 4.5 13.5H11L10 22l9-12h-6.5L13 2Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    mouse: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="7" y="3" width="10" height="18" rx="5" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    net: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M12 19.5h.01M5 12.5a10 10 0 0 1 14 0M8.2 15.6a5.6 5.6 0 0 1 7.6 0" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="19.3" r="1.1" fill="currentColor"/></svg>',
    xbox: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8"/><path d="M7 6.8c2.2 1 4 3 5 5.2 1-2.2 2.8-4.2 5-5.2M6.5 17.6c1.2-2.6 3-4.6 5.5-6 2.5 1.4 4.3 3.4 5.5 6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    memory: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    cpu: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.8"/><rect x="9.5" y="9.5" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    board: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="2.5" stroke="currentColor" stroke-width="1.8"/><rect x="7.5" y="7.5" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.6"/><path d="M15.5 8h1.5M15.5 11h1.5M8 16h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    search: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.8"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    target: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>',
    sparkle: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M12 3.5 14 9l5.5 2-5.5 2-2 5.5-2-5.5L4.5 11 10 9l2-5.5ZM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    broom: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none"><path d="M14 4l6 6M12.5 5.5l6 6M4 20l7-7M4 20c2.5-.3 4.6-1.3 6.2-3l-1.2-1.2C7.3 17.4 6.3 19.5 4 20Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  const OPT_ITEMS = [
    { id: 'gamemode', group: '系统与显示', icon: 'gamepad', title: 'Windows 游戏模式', desc: '阻止后台下载与驱动更新抢占资源，优先把 CPU/GPU 留给当前游戏。', badge: '帧率 +', badgeClass: 'hot' },
    { id: 'gamebar_dvr', group: '系统与显示', icon: 'video', title: '关闭 Game Bar 与后台录制', desc: '关闭 Xbox Game Bar 录屏与 Game DVR 后台捕获，减少编码器占用与掉帧。', badge: '帧率 +', badgeClass: 'hot' },
    { id: 'hags', group: '系统与显示', icon: 'gpu', title: '硬件加速 GPU 计划 (HAGS)', desc: '让显卡直接管理显存调度，降低游戏延迟；修改后需要重启电脑生效。', badge: '需重启', badgeClass: 'reboot' },
    { id: 'power_plan', group: '系统与显示', icon: 'bolt', title: '高性能 / 卓越性能电源计划', desc: '解除 CPU 降频与 PCIe 节能，优先启用“卓越性能”，不可用时回退“高性能”。', badge: '延迟 -', badgeClass: 'hot' },
    { id: 'mouse_accel', group: '系统与显示', icon: 'mouse', title: '关闭鼠标加速', desc: '关闭“提高指针精确度”，让鼠标移动 1:1 映射，拉枪更稳定。', badge: '手感稳定', badgeClass: '' },
    { id: 'transparency', group: '系统与显示', icon: 'sparkle', title: '关闭系统透明与窗口动画', desc: '减少桌面合成器与窗口动画开销，同时让系统响应更干脆。', badge: '帧率 +', badgeClass: 'hot' },

    { id: 'xbox_services', group: '服务与后台', icon: 'xbox', title: '禁用 Xbox 后台服务', desc: '停止 XblAuthManager、XblGameSave、XboxGipSvc、XboxNetApiSvc，释放内存与句柄。', badge: '释放内存', badgeClass: '' },
    { id: 'sysmain', group: '服务与后台', icon: 'memory', title: '关闭 SysMain 预读取服务', desc: '减少后台磁盘与内存持续占用，16GB 及以上内存的机器收益更明显。', badge: '释放内存', badgeClass: '' },
    { id: 'wsearch', group: '服务与后台', icon: 'search', title: '关闭 Windows 搜索索引', desc: '避免游戏时后台扫描磁盘，降低偶发卡顿；关闭后开始菜单搜索会变慢。', badge: '降低占用', badgeClass: '' },

    { id: 'network_throttle', group: '游戏专属', icon: 'net', title: '解除网络限速与多媒体节流', desc: '关闭 NetworkThrottlingIndex 与 SystemResponsiveness，并提升 Games 任务优先级。', badge: '延迟 -', badgeClass: 'hot' },
    { id: 'game_priority', group: '游戏专属', icon: 'target', title: '三角洲行动进程高优先级', desc: '为 deltaforceclient-win64-shipping.exe 设置 CPU 高优先级与 IO 优先级。', badge: '帧时间更稳', badgeClass: '' },
    { id: 'temp_clean', group: '游戏专属', icon: 'broom', title: '清理系统临时文件', desc: '清理 12 小时前的临时文件，自动跳过 NVIDIA DXCache / GLCache / D3DSCache 着色器缓存。', badge: '执行型', badgeClass: '' }
  ];

  const OPT_GROUP_ORDER = ['系统与显示', '服务与后台', '游戏专属'];

  function optStateFromApi(s) {
    const out = {};
    OPT_ITEMS.forEach(it => { out[it.id] = !!(s && s[it.id]); });
    return out;
  }

  async function reloadOptState(render = true) {
    const res = await api.getOptState();
    const fresh = optStateFromApi(res && res.state);
    state.opt.slim = !!(res && res.state && res.state.system_slim);
    if (!state.opt.loaded) {
      state.opt.saved = { ...fresh };
      state.opt.pending = { ...fresh };
      state.opt.loaded = true;
    } else {
      state.opt.saved = { ...fresh };
      // 保留用户尚未应用的更改
      OPT_ITEMS.forEach(it => {
        if (state.opt.dirty && state.opt.pending[it.id] !== undefined) {
          // 只有当该值与之前已保存状态不同（说明用户改过）才保留
          if (state.opt.pending[it.id] === fresh[it.id]) state.opt.pending[it.id] = fresh[it.id];
        }
      });
    }
    state.opt.dirty = OPT_ITEMS.some(it => !!state.opt.pending[it.id] !== !!state.opt.saved[it.id]);
    if (render) renderOptUI();
  }

  function renderOptUI() {
    const wrap = $('#optGroups');
    wrap.innerHTML = '';
    OPT_GROUP_ORDER.forEach(group => {
      const items = OPT_ITEMS.filter(i => i.group === group);
      const sec = document.createElement('div');
      sec.className = 'opt-group';
      sec.innerHTML = `<div class="opt-group-title">${esc(group)}</div><div class="opt-list"></div>`;
      const list = sec.querySelector('.opt-list');
      items.forEach(it => {
        const on = !!state.opt.pending[it.id];
        const dirty = !!state.opt.pending[it.id] !== !!state.opt.saved[it.id];
        const el = document.createElement('div');
        el.className = 'opt-item' + (dirty && on ? ' pending-on' : '');
        el.dataset.id = it.id;
        el.dataset.on = String(on);
        el.innerHTML = `
          <div class="opt-icon">${OPT_ICON[it.icon] || ''}</div>
          <div class="opt-info">
            <div class="opt-title">${esc(it.title)} ${it.badge ? `<span class="opt-badge ${it.badgeClass}">${esc(it.badge)}</span>` : ''} ${dirty ? '<span class="opt-badge hot">待应用</span>' : ''}</div>
            <div class="opt-desc">${esc(it.desc)}</div>
          </div>
          <div class="switch" role="switch" aria-checked="${on}"></div>`;
        el.addEventListener('click', () => toggleOpt(it.id));
        list.appendChild(el);
      });
      wrap.appendChild(sec);
    });
    updateOptToolbar();
  }

  function updateOptToolbar() {
    const pending = state.opt.pending;
    const saved = state.opt.saved;
    const dirtyCount = OPT_ITEMS.filter(it => !!pending[it.id] !== !!saved[it.id]).length;
    state.opt.dirty = dirtyCount > 0;
    const onCount = OPT_ITEMS.filter(it => !!saved[it.id] && it.id !== 'temp_clean').length;
    $('#optOnCount').textContent = onCount;
    const text = $('#optDirtyText');
    if (dirtyCount > 0) {
      text.textContent = `有 ${dirtyCount} 项更改尚未应用，点击右侧按钮生效`;
      text.classList.add('dirty');
    } else {
      text.textContent = state.opt.loaded ? '当前状态已与系统同步' : '正在读取系统状态…';
      text.classList.remove('dirty');
    }
    $('#btnApplyOpt').style.display = dirtyCount > 0 ? 'inline-flex' : 'none';
    const anyBusy = state.opt.busy || state.opt.slimBusy;
    $('#btnApplyOpt').disabled = anyBusy;
    $('#btnApplyOpt').textContent = state.opt.busy ? '正在应用…' : `应用更改（${dirtyCount}）`;
    $('#btnDiscardOpt').style.display = dirtyCount > 0 ? 'inline-flex' : 'none';
    $('#btnSmartOpt').disabled = anyBusy;
    $('#btnRestoreOpt').disabled = anyBusy;
    $('#btnReloadOpt').disabled = anyBusy;
    $$('#optGroups .opt-item').forEach(el => {
      const id = el.dataset.id;
      const on = !!state.opt.pending[id];
      el.dataset.on = String(on);
      const dirty = on !== !!state.opt.saved[id];
      el.classList.toggle('pending-on', dirty && on);
    });
    updateSlimUI();
  }

  function updateSlimUI() {
    const on = !!state.opt.slim;
    const busy = state.opt.busy || state.opt.slimBusy;
    const badge = $('#slimStateBadge');
    if (badge) {
      badge.textContent = on ? '已精简' : '未精简';
      badge.className = 'opt-badge' + (on ? ' hot' : '');
    }
    const text = $('#slimStateText');
    if (text) {
      if (state.opt.slimBusy) text.textContent = state.opt.slimAction === 'restore' ? '正在等待管理员授权（请在弹出的 UAC 窗口点击“是”）…' : '正在等待管理员授权（请在弹出的 UAC 窗口点击“是”）…';
      else if (state.opt.busy) text.textContent = '正在应用其他优化，请稍候…';
      else if (on) text.textContent = '系统精简已开启：后台遥测、错误报告、冗余计划任务与推广推荐已关闭，可随时点击“还原精简”恢复。';
      else text.textContent = '尚未精简。首次执行会自动备份原始服务与计划任务状态，可随时一键还原。';
    }
    const applyBtn = $('#btnSlimApply');
    if (applyBtn) {
      applyBtn.disabled = busy || on;
      applyBtn.textContent = state.opt.slimBusy && state.opt.slimAction === 'apply' ? '正在精简…' : (on ? '已精简' : '一键精简系统');
    }
    const restoreBtn = $('#btnSlimRestore');
    if (restoreBtn) {
      restoreBtn.disabled = busy || !on;
      restoreBtn.textContent = state.opt.slimBusy && state.opt.slimAction === 'restore' ? '正在还原…' : '还原精简';
    }
  }

  async function applySlimSystem() {
    if (state.opt.busy || state.opt.slimBusy) return;
    state.opt.slimBusy = true;
    state.opt.slimAction = 'apply';
    updateOptToolbar();
    const res = await api.applySlimSystem();
    state.opt.slimBusy = false;
    state.opt.slimAction = '';
    if (res && res.ok) {
      state.opt.loaded = false;
      await reloadOptState(true);
      openModal({
        icon: '✓',
        title: '系统精简完成',
        sub: '后台遥测、冗余服务与计划任务已关闭，部分项目重启后更彻底',
        html: optLogHtml(res.log),
        actions: [{ label: '知道了', cls: 'btn-primary' }]
      });
      toast('系统精简完成', 'success');
    } else {
      await reloadOptState(true);
      const msg = (res && res.error) || '系统精简失败';
      toast(msg, 'error');
      openModal({
        icon: '!',
        title: '系统精简未完成',
        sub: '未做任何不可恢复的修改',
        html: `<div>${esc(msg)}</div><div class="modal-hint">如果取消了管理员授权，请重新点击“一键精简系统”并在 UAC 窗口选择“是”。</div>`,
        actions: [{ label: '知道了', cls: 'btn-primary' }]
      });
    }
  }

  async function restoreSlimSystem() {
    if (state.opt.busy || state.opt.slimBusy) return;
    state.opt.slimBusy = true;
    state.opt.slimAction = 'restore';
    updateOptToolbar();
    const res = await api.restoreSlimSystem();
    state.opt.slimBusy = false;
    state.opt.slimAction = '';
    if (res && res.ok) {
      state.opt.loaded = false;
      await reloadOptState(true);
      openModal({
        icon: '↺',
        title: '系统精简已还原',
        sub: '后台服务、计划任务与遥测设置已恢复到精简前状态',
        html: optLogHtml(res.log),
        actions: [{ label: '知道了', cls: 'btn-primary' }]
      });
      toast('系统精简已还原', 'success');
    } else {
      await reloadOptState(true);
      const msg = (res && res.error) || '还原精简失败';
      toast(msg, 'error');
      openModal({
        icon: '!',
        title: '还原精简未完成',
        sub: '请确认已允许管理员权限',
        html: `<div>${esc(msg)}</div>`,
        actions: [{ label: '知道了', cls: 'btn-primary' }]
      });
    }
  }

  function toggleOpt(id) {
    if (state.opt.busy || state.opt.slimBusy) return;
    state.opt.pending[id] = !state.opt.pending[id];
    // 局部更新该项，避免整页重绘带来的闪动
    const el = document.querySelector(`.opt-item[data-id="${id}"]`);
    if (el) {
      const on = !!state.opt.pending[id];
      const dirty = on !== !!state.opt.saved[id];
      el.dataset.on = String(on);
      el.classList.toggle('pending-on', dirty && on);
      const title = el.querySelector('.opt-title');
      const badge = title.querySelector('.opt-badge.hot:last-child');
      const existing = Array.from(title.querySelectorAll('.opt-badge')).find(b => b.textContent === '待应用');
      if (dirty && on && !existing) {
        const s = document.createElement('span');
        s.className = 'opt-badge hot';
        s.textContent = '待应用';
        title.appendChild(s);
      } else if ((!dirty || !on) && existing) {
        existing.remove();
      }
      const sw = el.querySelector('.switch');
      if (sw) sw.setAttribute('aria-checked', String(on));
    }
    state.opt.dirty = OPT_ITEMS.some(it => !!state.opt.pending[it.id] !== !!state.opt.saved[it.id]);
    updateOptToolbar();
  }

  function optLogHtml(log) {
    if (!Array.isArray(log) || !log.length) return '<div>操作已完成。</div>';
    return log.map(line => {
      const isErr = /失败|错误|拒绝|无法/.test(line);
      return `<div class="res-step"><span class="${isErr ? 'res-fail' : 'res-ok'}">${isErr ? '✕' : '✓'}</span><span>${esc(line)}</span></div>`;
    }).join('');
  }

  async function applyOptSelection(selMap, quiet = false) {
    if (state.opt.busy || state.opt.slimBusy) return { ok: false };
    state.opt.busy = true;
    updateOptToolbar();
    $('#btnSmartOpt').disabled = true;
    $('#btnRestoreOpt').disabled = true;
    $('#optDirtyText').textContent = '正在等待管理员授权（请在弹出的 UAC 窗口点击“是”）…';
    $('#optDirtyText').classList.add('dirty');
    const selection = OPT_ITEMS.map(it => ({ id: it.id, enabled: !!selMap[it.id] }));
    const res = await api.applyOptimize(selection);
    state.opt.busy = false;
    $('#btnSmartOpt').disabled = false;
    $('#btnRestoreOpt').disabled = false;
    if (res && res.ok) {
      // 重新读取真实系统状态
      const freshRes = await api.getOptState();
      state.opt.saved = optStateFromApi(freshRes && freshRes.state);
      state.opt.slim = !!(freshRes && freshRes.state && freshRes.state.system_slim);
      state.opt.pending = { ...state.opt.saved };
      state.opt.dirty = false;
      renderOptUI();
      if (!quiet) {
        openModal({
          icon: '✓',
          title: '优化已应用',
          sub: '部分项目（如 HAGS）需要重启电脑后生效',
          html: optLogHtml(res.log),
          actions: [{ label: '知道了', cls: 'btn-primary' }]
        });
        toast('系统优化应用成功', 'success');
      }
      return res;
    } else {
      const msg = (res && res.error) || '应用失败';
      await reloadOptState(true);
      if (!quiet) toast(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  $('#btnSmartOpt').addEventListener('click', () => {
    const all = {};
    OPT_ITEMS.forEach(it => { all[it.id] = true; });
    state.opt.pending = { ...all };
    renderOptUI();
    applyOptSelection(all);
  });
  $('#btnRestoreOpt').addEventListener('click', () => {
    openModal({
      icon: '↺',
      title: '恢复全部默认设置',
      sub: '将关闭所有清约调试 OS 优化项并还原 Windows 默认值',
      html: '<div>会恢复游戏模式、Game DVR、HAGS、电源计划、鼠标加速、多媒体调度、Xbox 服务、SysMain、搜索索引、进程优先级与透明效果的系统默认状态。需要管理员权限。</div><div class="modal-hint">系统精简不包含在这 12 项内；如需恢复，请在下方“一键精简系统”卡片中点击“还原精简”。</div>',
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '恢复默认', cls: 'btn-primary', onClick: () => {
          const none = {};
          OPT_ITEMS.forEach(it => { none[it.id] = false; });
          state.opt.pending = { ...none };
          renderOptUI();
          applyOptSelection(none);
        } }
      ]
    });
  });
  $('#btnApplyOpt').addEventListener('click', () => applyOptSelection(state.opt.pending));
  $('#btnDiscardOpt').addEventListener('click', () => {
    state.opt.pending = { ...state.opt.saved };
    state.opt.dirty = false;
    renderOptUI();
  });
  $('#btnReloadOpt').addEventListener('click', async () => {
    state.opt.loaded = false;
    state.opt.dirty = false;
    await reloadOptState(true);
    toast('已重新读取系统状态');
  });
  $('#btnSlimApply').addEventListener('click', () => {
    if (state.opt.slim) { toast('系统精简已开启，可随时点击“还原精简”恢复'); return; }
    openModal({
      icon: '✦',
      title: '一键精简系统',
      sub: '关闭非必要后台服务、遥测与计划任务，把资源留给游戏',
      html: `<div>会精简：诊断遥测、错误报告、离线地图、传真、远程注册表、Ndu 网络监控，以及遥测计划和开始菜单推广推荐。</div>
        <div class="modal-hint">首次执行会自动备份原始状态；不会关闭 Defender、Windows Update、音频、蓝牙、打印和网络驱动，可随时点“还原精简”恢复。需要管理员权限（UAC）。</div>`,
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '开始精简', cls: 'btn-primary', onClick: () => applySlimSystem() }
      ]
    });
  });
  $('#btnSlimRestore').addEventListener('click', () => {
    if (!state.opt.slim) { toast('当前没有已开启的系统精简'); return; }
    openModal({
      icon: '↺',
      title: '还原系统精简',
      sub: '将恢复精简前的后台服务、计划任务与遥测设置',
      html: '<div>会按照首次精简时保存的备份还原服务启动方式、计划任务和注册表项；不会影响你已应用的其他 12 项优化或 CPU / 平台调校。需要管理员权限。</div>',
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '还原精简', cls: 'btn-primary', onClick: () => restoreSlimSystem() }
      ]
    });
  });

  // ------------------------------------------------------------------
  // CPU & platform page
  // ------------------------------------------------------------------
  const CPU_ITEMS = [
    { id: 'cpu_boost', group: 'CPU 睿频与调度', icon: 'cpu', title: '处理器性能提升模式：激进', desc: '接通电源时将睿频策略设为 Aggressive，减少重载场景下频率回落；日常待机仍会自动降频。', badge: '睿频更稳', badgeClass: 'hot' },
    { id: 'cpu_parking', group: 'CPU 睿频与调度', icon: 'bolt', title: '关闭核心停泊（Core Parking）', desc: '让全部核心保持可调度，避免游戏线程被调度到停泊核心造成 1% Low 抖动。', badge: '1% Low +', badgeClass: 'hot' },
    { id: 'cpu_priority', group: 'CPU 睿频与调度', icon: 'target', title: '前台程序优先调度', desc: '将 Win32PrioritySeparation 设为 38，让前台游戏获得更短时间片与更高调度优先级。', badge: '响应更快', badgeClass: '' },
    { id: 'cpu_throttle', group: 'CPU 睿频与调度', icon: 'sparkle', title: '关闭 Windows 电源节流（EcoQoS）', desc: '阻止系统把游戏与后台进程降级为低功耗模式，降低后台任务抢占造成的卡顿；重启后完全生效。', badge: '需重启', badgeClass: 'reboot' },
    { id: 'cpu_pcie', group: '主板与平台电源', icon: 'gpu', title: '关闭 PCIe 链接状态电源管理', desc: '关闭显卡 / 主板 PCIe 链路的 L1 ASPM 节能，减少显卡降入低功耗状态后的唤醒延迟。', badge: '主板 / 显卡', badgeClass: '' },
    { id: 'cpu_usb', group: '主板与平台电源', icon: 'mouse', title: '关闭 USB 选择性暂停', desc: '防止主板空闲时挂起 USB 控制器与接收器，减少键盘 / 鼠标 / 耳机底座瞬间断连。', badge: '外设更稳', badgeClass: '' }
  ];
  const CPU_GROUP_ORDER = ['CPU 睿频与调度', '主板与平台电源'];

  function normText(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  function cpuStateFromApi(s) {
    const out = {};
    CPU_ITEMS.forEach(it => { out[it.id] = !!(s && s[it.id]); });
    return out;
  }

  async function reloadCpuState(render = true) {
    const res = await api.getOptState();
    const fresh = cpuStateFromApi(res && res.state);
    if (!state.cpu.loaded || !state.cpu.dirty || !state.cpu.pending || !Object.keys(state.cpu.pending).length) {
      state.cpu.pending = { ...fresh };
    }
    state.cpu.saved = { ...fresh };
    state.cpu.loaded = true;
    state.cpu.dirty = CPU_ITEMS.some(it => !!state.cpu.pending[it.id] !== !!state.cpu.saved[it.id]);
    if (render) { renderCpuUI(); renderCpuHero(); }
  }

  function renderCpuUI() {
    const wrap = $('#cpuGroups');
    if (!wrap) return;
    wrap.innerHTML = '';
    CPU_GROUP_ORDER.forEach(group => {
      const items = CPU_ITEMS.filter(i => i.group === group);
      const sec = document.createElement('div');
      sec.className = 'opt-group';
      sec.innerHTML = `<div class="opt-group-title">${esc(group)}</div><div class="opt-list"></div>`;
      const list = sec.querySelector('.opt-list');
      items.forEach(it => {
        const on = !!state.cpu.pending[it.id];
        const dirty = !!state.cpu.pending[it.id] !== !!state.cpu.saved[it.id];
        const el = document.createElement('div');
        el.className = 'opt-item' + (dirty && on ? ' pending-on' : '');
        el.dataset.cpuId = it.id;
        el.dataset.on = String(on);
        el.innerHTML = `
          <div class="opt-icon">${OPT_ICON[it.icon] || ''}</div>
          <div class="opt-info">
            <div class="opt-title">${esc(it.title)} ${it.badge ? `<span class="opt-badge ${it.badgeClass}">${esc(it.badge)}</span>` : ''} ${dirty ? '<span class="opt-badge hot">待应用</span>' : ''}</div>
            <div class="opt-desc">${esc(it.desc)}</div>
          </div>
          <div class="switch" role="switch" aria-checked="${on}"></div>`;
        el.addEventListener('click', () => toggleCpu(it.id));
        list.appendChild(el);
      });
      wrap.appendChild(sec);
    });
    updateCpuToolbar();
  }

  function updateCpuToolbar() {
    const pending = state.cpu.pending || {};
    const saved = state.cpu.saved || {};
    const dirtyCount = CPU_ITEMS.filter(it => !!pending[it.id] !== !!saved[it.id]).length;
    state.cpu.dirty = dirtyCount > 0;
    const onCount = CPU_ITEMS.filter(it => !!saved[it.id]).length;
    const chip = $('#cpuOnChip');
    if (chip) chip.textContent = `已开启 ${onCount}/6 项`;
    const busy = state.cpu.busy || state.cpu.hwBusy;
    const text = $('#cpuDirtyText');
    if (text) {
      if (state.cpu.hwBusy) { text.textContent = '正在按硬件应用一键优化，请在弹出的 UAC 窗口点击“是”…'; text.classList.add('dirty'); }
      else if (state.cpu.busy) { text.textContent = '正在等待管理员授权（请在弹出的 UAC 窗口点击“是”）…'; text.classList.add('dirty'); }
      else if (dirtyCount > 0) { text.textContent = `有 ${dirtyCount} 项 CPU / 平台更改尚未应用，点击右侧按钮生效`; text.classList.add('dirty'); }
      else { text.textContent = state.cpu.loaded ? '当前 CPU 与平台状态已与系统同步' : '正在读取 CPU 设置…'; text.classList.remove('dirty'); }
    }
    const applyBtn = $('#btnCpuApply');
    if (applyBtn) {
      applyBtn.style.display = dirtyCount > 0 ? 'inline-flex' : 'none';
      applyBtn.disabled = busy;
      applyBtn.textContent = state.cpu.busy ? '正在应用…' : `应用 CPU 更改（${dirtyCount}）`;
    }
    const discardBtn = $('#btnCpuDiscard');
    if (discardBtn) discardBtn.style.display = dirtyCount > 0 ? 'inline-flex' : 'none';
    ['btnCpuAll', 'btnCpuRestore', 'btnCpuApply', 'btnCpuDiscard', 'btnHwBoost', 'btnReloadCpu'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = busy;
    });
  }

  function toggleCpu(id) {
    if (state.cpu.busy || state.cpu.hwBusy) return;
    state.cpu.pending[id] = !state.cpu.pending[id];
    renderCpuUI();
    renderCpuHero();
  }

  async function applyCpuSelection(cpuSelMap, quiet = false) {
    if (state.cpu.busy || state.cpu.hwBusy || state.opt.slimBusy) return { ok: false };
    state.cpu.busy = true;
    updateCpuToolbar();
    // 先读取系统真实状态，避免只应用 CPU 设置时把原有 12 项系统优化复位
    const cur = await api.getOptState();
    const sysNow = optStateFromApi(cur && cur.state);
    const selection = [];
    OPT_ITEMS.forEach(it => selection.push({ id: it.id, enabled: !!sysNow[it.id] }));
    CPU_ITEMS.forEach(it => selection.push({ id: it.id, enabled: !!cpuSelMap[it.id] }));
    const res = await api.applyOptimize(selection);
    state.cpu.busy = false;
    if (res && res.ok) {
      const freshRes = await api.getOptState();
      const fs = freshRes && freshRes.state;
      state.opt.saved = optStateFromApi(fs);
      state.opt.slim = !!(fs && fs.system_slim);
      state.opt.pending = { ...state.opt.saved };
      state.opt.dirty = false;
      renderOptUI();
      state.cpu.saved = cpuStateFromApi(fs);
      state.cpu.pending = { ...state.cpu.saved };
      state.cpu.dirty = false;
      state.cpu.loaded = true;
      renderCpuUI();
      renderCpuHero();
      if (!quiet) {
        openModal({
          icon: '✓',
          title: 'CPU 与平台优化已应用',
          sub: '部分项目（如电源节流、调度参数）重启后完全生效',
          html: optLogHtml(res.log),
          actions: [{ label: '知道了', cls: 'btn-primary' }]
        });
        toast('CPU 优化已应用', 'success');
      }
      return res;
    }
    await reloadCpuState(true);
    updateCpuToolbar();
    const msg = (res && res.error) || '应用失败';
    if (!quiet) toast(msg, 'error');
    return { ok: false, error: msg };
  }

  function renderCpuHero() {
    const nameEl = $('#cpuHeroName');
    if (!nameEl) return;
    const info = state.info;
    if (!info) {
      nameEl.textContent = '正在读取处理器信息…';
      $('#cpuHeroMeta').textContent = '';
      $('#cpuHeroChips').innerHTML = '';
      return;
    }
    const cpuName = normText(info.cpu) || '未检测到处理器';
    const isAmd = /AMD/i.test((info.cpuManufacturer || '') + ' ' + cpuName);
    const isIntel = /Intel/i.test((info.cpuManufacturer || '') + ' ' + cpuName);
    const vendor = isAmd ? 'AMD' : isIntel ? 'Intel' : 'CPU';
    const ghz = info.cpuMaxClock ? (info.cpuMaxClock / 1000).toFixed(2) + ' GHz' : '';
    const metaParts = [];
    if (info.cores) metaParts.push(`${info.cores} 核 ${info.threads || info.cores} 线程`);
    if (ghz) metaParts.push(`基准 ${ghz}`);
    if (info.socket) metaParts.push(info.socket);
    if (info.ramGb) metaParts.push(`内存 ${info.ramGb} GB`);
    nameEl.textContent = cpuName;
    $('#cpuHeroMeta').textContent = metaParts.join(' · ');
    const onCount = CPU_ITEMS.filter(it => !!(state.cpu.saved && state.cpu.saved[it.id])).length;
    const virtChip = info.virtFirmware === false
      ? '<span class="cpu-chip warn">固件虚拟化：未开启</span>'
      : (info.virtFirmware === true ? '<span class="cpu-chip">固件虚拟化：已开启</span>' : '');
    $('#cpuHeroChips').innerHTML = `
      <span class="cpu-chip">${esc(vendor)} 平台</span>
      <span class="cpu-chip">${info.isLaptop ? '笔记本 · 插电生效' : '台式机'}</span>
      <span class="cpu-chip on" id="cpuOnChip">已开启 ${onCount}/6 项</span>
      ${virtChip}
      ${info.hypervisor ? '<span class="cpu-chip">Hyper-V / VBS 运行中</span>' : ''}`;
  }

  function renderHwBoost() {
    const grid = $('#hwGrid');
    if (!grid) return;
    const info = state.info;
    if (!info) {
      grid.innerHTML = '';
      $('#hwSummary').textContent = '正在读取显卡、CPU 与主板信息…';
      return;
    }
    const gpu = activeGpu();
    const gpuRaw = gpu ? gpu.name : '';
    const gpuShort = gpuRaw ? gpuRaw.replace(/NVIDIA GeForce\s*/i, '').replace(/AMD\s*/i, '').replace(/Intel\(R\)\s*/i, '').trim() : '未检测到显卡';
    const gpuVendor = /NVIDIA/i.test(gpuRaw) ? 'NVIDIA' : (/AMD|Radeon/i.test(gpuRaw) ? 'AMD' : (/Intel/i.test(gpuRaw) ? 'Intel' : '显卡'));
    const series = state.detectedSeries || state.series;
    const isNv = isNvidia(series);
    const nipKey = npiForCurrentSeries();
    const gpuMeta = gpu
      ? `${gpuVendor}${isNv && gpu.driverVersion ? ' · 驱动 ' + nvidiaVersionFromDriver(gpu.driverVersion) : ''}${gpu.vramGb ? ' · ' + gpu.vramGb + ' GB 显存' : ''}`
      : '驱动信息不可用';
    const gpuRec = `游戏模式 · 关闭 DVR · HAGS${isNv && nipKey ? ` · ${nipKey}.nip 预设` : ' · 优先性能调度'}`;

    const cpuName = normText(info.cpu) || '未检测到处理器';
    const cpuVendor = /AMD/i.test((info.cpuManufacturer || '') + ' ' + cpuName) ? 'AMD' : (/Intel/i.test((info.cpuManufacturer || '') + ' ' + cpuName) ? 'Intel' : 'CPU');
    const cpuMeta = `${info.cores || '—'} 核 ${info.threads || '—'} 线程${info.cpuMaxClock ? ' · 基准 ' + (info.cpuMaxClock / 1000).toFixed(2) + ' GHz' : ''}`;
    const cpuRec = '激进睿频 · 关闭核心停泊 · 前台优先调度 · 关闭电源节流';

    const boardName = normText([info.boardVendor, info.boardProduct].filter(Boolean).join(' ')) || '未检测到主板型号';
    const boardMetaParts = [];
    if (info.boardVersion) boardMetaParts.push('版本 ' + info.boardVersion);
    if (info.biosVersion) boardMetaParts.push('BIOS ' + info.biosVersion);
    if (info.biosDate) boardMetaParts.push(info.biosDate);
    if (!boardMetaParts.length) boardMetaParts.push('BIOS 信息不可用');
    const virtWarn = info.virtFirmware === false;
    const boardRec = `PCIe ASPM 关闭 · USB 选择性暂停关闭${virtWarn ? ' · BIOS 可开启虚拟化' : ''}`;

    const tile = (icon, label, name, meta, rec) => `
      <div class="hw-tile">
        <div class="hw-tile-top"><div class="hw-tile-icon">${OPT_ICON[icon] || ''}</div><div class="hw-tile-label">${esc(label)}</div></div>
        <div class="hw-tile-name">${esc(name)}</div>
        <div class="hw-tile-meta">${esc(meta)}</div>
        <div class="hw-tile-rec">推荐：${esc(rec)}</div>
      </div>`;
    grid.innerHTML =
      tile('gpu', '显卡 GPU', gpuShort, gpuMeta, gpuRec) +
      tile('cpu', '处理器 CPU', cpuName, cpuMeta, cpuRec) +
      tile('board', '主板 / BIOS', boardName, boardMetaParts.join(' · '), boardRec);
    $('#hwSummary').textContent = `已识别 ${gpuVendor} 显卡、${cpuVendor} 处理器和 ${info.boardVendor || '当前'} 主板：点右侧按钮会按这套硬件套用推荐优化${isNv && nipKey ? `（含 ${nipKey}.nip 预设）` : ''}。`;
  }

  async function runHardwareBoost() {
    if (state.cpu.hwBusy || state.cpu.busy || state.opt.busy || state.opt.slimBusy) return;
    state.cpu.hwBusy = true;
    const btn = $('#btnHwBoost');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = '① 正在优化系统 / CPU / 主板…'; }
    updateCpuToolbar();
    const selection = [];
    OPT_ITEMS.forEach(it => selection.push({ id: it.id, enabled: true }));
    CPU_ITEMS.forEach(it => selection.push({ id: it.id, enabled: true }));
    const optRes = await api.applyOptimize(selection);
    const steps = [];
    steps.push({
      name: '显卡 / CPU / 主板 优化',
      ok: !!(optRes && optRes.ok),
      detail: optRes && optRes.ok ? '系统优化 + CPU 睿频 / 调度 + 主板 PCIe / USB 策略已写入' : ((optRes && optRes.error) || '失败或被取消')
    });
    if (optRes && optRes.ok) {
      const freshRes = await api.getOptState();
      const fs = freshRes && freshRes.state;
      state.opt.saved = optStateFromApi(fs); state.opt.slim = !!(fs && fs.system_slim); state.opt.pending = { ...state.opt.saved }; state.opt.dirty = false; renderOptUI();
      state.cpu.saved = cpuStateFromApi(fs); state.cpu.pending = { ...state.cpu.saved }; state.cpu.dirty = false; state.cpu.loaded = true;
      renderCpuUI(); renderCpuHero();
      const isNv = isNvidia(state.detectedSeries || state.series);
      const nipKey = npiForCurrentSeries();
      if (isNv && nipKey) {
        if (btn) btn.textContent = `② 正在写入 ${nipKey}.nip…`;
        const npiRes = await api.applyPreset(nipKey);
        steps.push({
          name: `NVIDIA 显卡专用配置 ${nipKey}.nip`,
          ok: !!(npiRes && npiRes.ok),
          detail: npiRes && npiRes.ok ? '已写入三角洲行动专用 3D 配置' : ((npiRes && npiRes.error) || '失败或被取消')
        });
      } else {
        steps.push({ name: 'NVIDIA 显卡专用配置', ok: true, detail: '非 NVIDIA 显卡或暂无匹配预设，已跳过 NPI 步骤' });
      }
    } else {
      steps.push({ name: 'NVIDIA 显卡专用配置', ok: true, detail: '前面的优化未完成，未继续写入 NPI 预设' });
    }
    const info = state.info || {};
    if (info.virtFirmware === false) {
      steps.push({ name: 'BIOS 提示', ok: true, detail: '检测到固件虚拟化（VT-x / AMD-V）未开启；如反作弊或虚拟机需要，请在开机时进 BIOS 开启。' });
    }
    state.cpu.hwBusy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = oldHtml; }
    updateCpuToolbar();
    const allOk = steps.every(s => s.ok);
    const gpu = activeGpu();
    const gpuShort = gpu ? gpu.name.replace(/NVIDIA GeForce\s*/i, '').replace(/AMD\s*/i, '').trim() : '显卡';
    const html = steps.map(s => `<div class="res-step"><span class="${s.ok ? 'res-ok' : 'res-fail'}">${s.ok ? '✓' : '✕'}</span><span><b>${esc(s.name)}</b>：${esc(s.detail)}</span></div>`).join('') +
      `<div style="margin-top:10px;padding:10px 12px;background:#f6f7f9;border-radius:12px;font-size:12px;color:#555;">HAGS、电源节流和部分调度参数需要重启电脑后完全生效；CPU 调校只在接通电源时生效，拔掉电源不会强行拉高频率。</div>`;
    openModal({
      icon: allOk ? '✓' : '!',
      title: allOk ? '按硬件一键优化完成' : '部分步骤未完成',
      sub: `${gpuShort} · ${esc(normText(info.cpu) || 'CPU')} · ${esc(normText(info.boardVendor || '主板'))}`,
      html,
      actions: [{ label: '知道了', cls: 'btn-primary' }]
    });
    if (allOk) toast('按硬件一键优化已应用', 'success');
  }

  $('#btnCpuAll').addEventListener('click', () => {
    if (state.cpu.busy || state.cpu.hwBusy) return;
    const all = {};
    CPU_ITEMS.forEach(it => { all[it.id] = true; });
    state.cpu.pending = { ...all };
    renderCpuUI();
    applyCpuSelection(all);
  });
  $('#btnCpuRestore').addEventListener('click', () => {
    if (state.cpu.busy || state.cpu.hwBusy) return;
    openModal({
      icon: '↺',
      title: '恢复 CPU 与平台默认设置',
      sub: '将把 CPU 睿频、核心停泊、前台调度、电源节流与主板 PCIe / USB 节能恢复为 Windows 默认值',
      html: '<div>只影响 CPU 与平台相关的 6 项设置，不会改动你在“优化”页已经应用的 12 项系统优化。需要管理员权限。</div>',
      actions: [
        { label: '取消', cls: 'btn-soft' },
        { label: '恢复默认', cls: 'btn-primary', onClick: () => {
          const none = {};
          CPU_ITEMS.forEach(it => { none[it.id] = false; });
          state.cpu.pending = { ...none };
          renderCpuUI();
          applyCpuSelection(none);
        } }
      ]
    });
  });
  $('#btnCpuApply').addEventListener('click', () => applyCpuSelection(state.cpu.pending));
  $('#btnCpuDiscard').addEventListener('click', () => {
    state.cpu.pending = { ...state.cpu.saved };
    state.cpu.dirty = false;
    renderCpuUI();
    renderCpuHero();
  });
  $('#btnReloadCpu').addEventListener('click', async () => {
    state.cpu.loaded = false;
    state.cpu.dirty = false;
    await reloadCpuState(true);
    await loadHardware();
    toast('已重新检测 CPU、主板与设置状态');
  });
  $('#btnHwBoost').addEventListener('click', runHardwareBoost);

  // ------------------------------------------------------------------
  // Settings modal (auto start / tray / update check)
  // ------------------------------------------------------------------
  let currentAppVersion = '1.2.0';
  const XIANYU_URL = 'https://m.tb.cn/h.QabSSf6?tk=fzLK6sPvrf1';
  const XIANYU_SHARE_TEXT = '【闲鱼】https://m.tb.cn/h.QabSSf6?tk=fzLK6sPvrf1 MF287 「我在闲鱼发布了【玩《三角洲行动》帧率不稳、1% Low 掉得厉害、画面发灰、】」\n点击链接直接打开';

  function fmtUpdateSize(n) {
    if (!n) return '0 MB';
    return (Number(n) / 1024 / 1024).toFixed(1) + ' MB';
  }

  if (api.onUpdateProgress) {
    api.onUpdateProgress((p) => {
      if (!p || p.id !== 'app-update') return;
      const bar = $('#updProgressBar');
      if (!bar) return;
      const pct = p.status === 'done' ? 100 : (p.total ? Math.max(0, Math.min(100, p.percent || 0)) : 0);
      bar.style.width = pct + '%';
      const pctEl = $('#updProgressPct');
      if (pctEl) pctEl.textContent = Math.round(pct) + '%';
      const textEl = $('#updProgressText');
      if (textEl) {
        if (p.status === 'testing') textEl.textContent = p.detail || '正在测速选择最快下载线路…';
        else if (p.status === 'connecting') textEl.textContent = p.line ? `正在连接 ${p.line}…` : (p.mirror ? '正在连接加速下载线路…' : '正在连接更新服务器…');
        else if (p.status === 'downloading') textEl.textContent = (p.line ? `【${p.line}】` : '') + (p.total ? `正在下载 ${fmtUpdateSize(p.received)} / ${fmtUpdateSize(p.total)}` : `已下载 ${fmtUpdateSize(p.received)}`);
        else if (p.status === 'done') textEl.textContent = '下载完成';
        else if (p.status === 'error') textEl.textContent = '下载失败：' + (p.error || '未知错误');
        else if (p.status === 'cancelled') textEl.textContent = '已取消下载';
      }
    });
  }

  function startUpdateDownload(info) {
    openModal({
      icon: '↓',
      title: `正在下载更新 v${esc(info.latestVersion)}`,
      sub: info.assetName ? `更新包：${esc(info.assetName)}${info.assetSize ? ' · ' + fmtUpdateSize(info.assetSize) : ''}` : '正在连接更新服务器…',
      lock: true,
      html: `<div class="update-progress-wrap">
        <div class="update-progress-track"><div class="update-progress-bar" id="updProgressBar"></div></div>
        <div class="update-progress-meta"><span id="updProgressText">正在连接更新服务器…</span><span id="updProgressPct">0%</span></div>
        <div class="modal-hint">开始前会先测速选择最快的加速线路；下载中连续几秒没速度或明显过慢会自动切换下一条线路。下载与安装完成后更新窗口会自动关闭并重启，刚才下载的安装包也会自动清理，设置与自定义滤镜预设不会丢失。</div>
      </div>`,
      actions: [{ label: '取消下载', cls: 'btn-soft', onClick: () => { api.cancelUpdateDownload(); } }]
    });
    (async () => {
      const dl = await api.downloadUpdate({
        url: info.downloadUrl,
        fileName: info.assetName || '',
        version: info.latestVersion,
        sha256: info.sha256 || '',
        size: info.assetSize || 0
      });
      if (!dl || !dl.ok) {
        if (dl && dl.cancelled) { toast('已取消下载'); return; }
        const pageUrl = info.releasePage || info.url || '';
        openModal({
          icon: '!',
          title: '更新包下载失败',
          sub: `v${esc(info.latestVersion)}`,
          html: `<div>${esc((dl && dl.error) || '未知错误')}</div><div class="modal-hint">可以点“打开下载页”改用手动下载新版压缩包。</div>`,
          actions: [
            { label: '关闭', cls: 'btn-soft' },
            ...(pageUrl ? [{ label: '打开下载页', cls: 'btn-primary', onClick: () => api.openExternal(pageUrl) }] : [])
          ]
        });
        return;
      }
      openModal({
        icon: '✓',
        title: `v${esc(info.latestVersion)} 更新包已下载完成`,
        sub: dl.fileName,
        html: `<div style="word-break:break-all;">下载位置：${esc(dl.path)}（${fmtUpdateSize(dl.size)}）</div>
          <div class="modal-hint">点“立即重启并安装”后更新窗口会自动关闭，软件自动退出、解压新版并替换当前程序文件夹，再自动重新打开；更新完成后安装包会自动清理，设置和自定义滤镜预设不会丢失。</div>`,
        actions: [
          { label: '稍后', cls: 'btn-soft', onClick: () => toast('更新包已保存，可稍后手动解压覆盖') },
          { label: '立即重启并安装', cls: 'btn-primary', onClick: async () => {
              const inst = await api.installUpdate(dl.path);
              if (!inst || !inst.ok) {
                openModal({
                  icon: '!',
                  title: '无法自动安装',
                  sub: '请手动解压新版压缩包覆盖旧文件夹',
                  html: `<div>${esc((inst && inst.error) || '未知错误')}</div>`,
                  actions: [
                    { label: '关闭', cls: 'btn-soft' },
                    { label: '打开更新包位置', cls: 'btn-primary', onClick: () => api.openPath(dl.path) }
                  ]
                });
                return;
              }
              closeModal();
              toast('更新完成，正在自动重启…', 'success');
            } }
        ]
      });
    })();
  }

  async function runUpdateCheck(urlOverride) {
    const btn = $('#btnCheckUpdateInModal');
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    const res = await api.checkUpdate(urlOverride || '');
    if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
    if (!res || !res.ok) { toast((res && res.error) || '检查更新失败', 'error'); return; }
    if (res.hasUpdate) {
      const notes = res.notes ? esc(res.notes).replace(/\n/g, '<br>') : '有新版本可用。';
      const pageUrl = res.releasePage || res.url || '';
      const canDownload = !!res.downloadUrl;
      const assetLine = res.assetName
        ? `<div class="modal-hint">更新包：${esc(res.assetName)}${res.assetSize ? '（' + fmtUpdateSize(res.assetSize) + '）' : ''}${canDownload ? '，支持应用内直接下载安装。' : ''}</div>`
        : '';
      openModal({
        icon: '↑',
        title: `发现新版本 v${res.latestVersion}`,
        sub: `当前版本 v${res.currentVersion}`,
        html: `<div class="update-notes">${notes}</div>${assetLine}${!canDownload && pageUrl ? '<div class="modal-hint">点击“打开下载页”获取新版压缩包，解压覆盖旧文件夹即可。</div>' : ''}`,
        actions: [
          { label: '稍后', cls: 'btn-soft' },
          ...(pageUrl ? [{ label: '打开下载页', cls: canDownload ? 'btn-soft' : 'btn-primary', onClick: () => api.openExternal(pageUrl) }] : []),
          ...(canDownload ? [{ label: '下载并安装', cls: 'btn-primary', onClick: () => startUpdateDownload(res) }] : [])
        ]
      });
    } else {
      toast(`已是最新版本 v${res.currentVersion}（更新源版本 v${res.latestVersion}）`, 'success');
    }
  }

  function collectFeedback() {
    const typeEl = $('#fbType');
    const descEl = $('#fbDesc');
    const contactEl = $('#fbContact');
    const type = typeEl ? typeEl.value : '其他问题';
    const description = descEl ? descEl.value.trim() : '';
    const contact = contactEl ? contactEl.value.trim() : '';
    const system = `${navigator.platform || 'Windows'} / ${navigator.userAgent || ''}`.slice(0, 360);
    const text = `【清约调试 OS 反馈】\n反馈类型：${type}\n软件版本：v${currentAppVersion}\n系统环境：${system}\n问题描述：${description || '（未填写）'}\n联系方式：${contact || '（未填写）'}`;
    return { type, description, contact, system, text };
  }

  function openFeedbackModal() {
    openModal({
      icon: '!',
      title: '问题反馈',
      sub: '描述越具体，定位和修复越快',
      html: `<div class="fb-form">
        <label class="settings-label" for="fbType" style="margin-top:0">反馈类型</label>
        <select class="modal-input fb-select" id="fbType">
          <option>优化失败 / 设置没生效</option>
          <option>游戏帧率 / 画面滤镜问题</option>
          <option>更新 / 安装问题</option>
          <option>功能建议</option>
          <option>其他问题</option>
        </select>
        <label class="settings-label" for="fbDesc">问题描述（必填）</label>
        <textarea class="modal-input" id="fbDesc" placeholder="例如：点击一键优化后某一步失败；或某游戏帧率低、1% Low 掉帧、画面发灰，写一下游戏名和具体现象。"></textarea>
        <label class="settings-label" for="fbContact">联系方式（选填）</label>
        <input class="modal-input" id="fbContact" placeholder="QQ / 微信 / 闲鱼，方便作者联系你">
        <div class="modal-hint">反馈会自动附带软件版本与系统环境；提交到 GitHub 需要登录，也可以直接复制反馈内容通过闲鱼发给作者。</div>
      </div>`,
      actions: [
        { label: '关闭', cls: 'btn-soft' },
        { label: '复制反馈内容', cls: 'btn-soft', closeAfter: false, onClick: async () => {
            const fb = collectFeedback();
            if (!fb.description) { toast('请先填写问题描述', 'error'); return; }
            await api.saveFeedback({ type: fb.type, description: fb.description, contact: fb.contact, system: fb.system });
            const r = await api.copyText(fb.text);
            if (r && r.ok) toast('反馈内容已复制，可直接发给作者', 'success');
            else toast('复制失败，请手动选择文本复制', 'error');
          } },
        { label: '去 GitHub 提交', cls: 'btn-primary', closeAfter: false, onClick: async () => {
            const fb = collectFeedback();
            if (!fb.description) { toast('请先填写问题描述', 'error'); return; }
            await api.saveFeedback({ type: fb.type, description: fb.description, contact: fb.contact, system: fb.system });
            await api.copyText(fb.text);
            const summary = fb.description.replace(/\s+/g, ' ').slice(0, 32);
            const title = `[反馈] ${fb.type}：${summary}`;
            const issueBody = `${fb.text}\n\n（补充说明可写在这里，截图可直接拖进输入框）`;
            const url = 'https://github.com/Hzy028005/qingyue-debug-os/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(issueBody.slice(0, 1200));
            await api.openExternal(url);
            toast('反馈内容已保存并复制，正在打开 GitHub 提交页…', 'success');
            closeModal();
          } }
      ]
    });
  }

  function openDonateModal() {
    openModal({
      icon: '♥',
      title: '打赏作者',
      sub: '清约调试 OS 免费使用，打赏完全自愿',
      html: `<div class="qr-grid">
        <div class="qr-card">
          <div class="qr-title"><span class="qr-dot wechat"></span>微信赞赏</div>
          <img class="qr-img" src="../assets/wechat-pay.png" alt="微信收款码">
          <div class="qr-tip">打开微信扫一扫</div>
        </div>
        <div class="qr-card">
          <div class="qr-title"><span class="qr-dot alipay"></span>支付宝赞赏</div>
          <img class="qr-img" src="../assets/alipay-pay.png" alt="支付宝收款码">
          <div class="qr-tip">打开支付宝扫一扫</div>
        </div>
      </div>
      <div class="modal-hint" style="text-align:center;margin-top:10px">每一份支持都会用于持续更新与优化，感谢你 ♥</div>`,
      actions: [{ label: '知道了', cls: 'btn-primary' }]
    });
  }

  async function openSettingsModal(opts = {}) {
    const res = await api.getSettings();
    const s = (res && res.settings) || { autoStart: false, tray: true, updateSaveDir: '', effectiveUpdateSaveDir: '', defaultUpdateSaveDir: '' };
    const ver = (res && res.version) || currentAppVersion;
    currentAppVersion = ver;
    const verEl = $('#brandVer');
    if (verEl) verEl.textContent = 'v' + ver;
    let currentUpdateDir = s.effectiveUpdateSaveDir || s.defaultUpdateSaveDir || '';
    let customDir = !!s.updateSaveDir;
    openModal({
      icon: '⚙',
      title: '设置',
      sub: `清约调试 OS v${ver}`,
      html: `<div class="settings-list">
        <div class="settings-row" id="rowAutoStart" data-on="${!!s.autoStart}">
          <div><div class="settings-name">开机启动</div><div class="settings-desc">登录 Windows 后自动在托盘待命，不弹出窗口；启动项写入当前用户。</div></div>
          <label class="settings-switch"><input type="checkbox" id="setAutoStart" ${s.autoStart ? 'checked' : ''}><span class="switch"></span></label>
        </div>
        <div class="settings-row" id="rowTray" data-on="${!!s.tray}">
          <div><div class="settings-name">Windows 托盘图标</div><div class="settings-desc">在任务栏右下角显示图标；开启后点右上角 × 会最小化到托盘，右键托盘菜单可真正退出。</div></div>
          <label class="settings-switch"><input type="checkbox" id="setTray" ${s.tray ? 'checked' : ''}><span class="switch"></span></label>
        </div>
        <div class="settings-update">
          <div class="settings-update-head">
            <div><div class="settings-name">检查更新</div><div class="settings-ver" style="margin-top:3px">当前版本 v${esc(ver)}</div></div>
            <button class="soft-btn btn-xs" id="btnCheckUpdateInModal">检查更新</button>
          </div>
        </div>
        <div class="settings-update">
          <div class="settings-update-head">
            <div><div class="settings-name">更新包下载位置</div><div class="settings-desc">新版压缩包下载到这里，安装成功后会自动清理。</div></div>
            <div class="settings-dir-actions">
              <button class="soft-btn btn-xs" id="btnOpenUpdateDir">打开</button>
              <button class="soft-btn btn-xs" id="btnChooseUpdateDir">更改</button>
            </div>
          </div>
          <div class="settings-path" id="setUpdateDirPath">${esc(currentUpdateDir)}</div>
          <div class="modal-hint settings-dir-hint"><span id="setUpdateDirMode">${customDir ? '自定义位置' : '默认下载文件夹'}</span><span id="resetUpdateDirWrap" style="${customDir ? '' : 'display:none'}"> · <button class="link-btn" id="btnResetUpdateDir">恢复默认</button></span></div>
        </div>
        <div class="settings-block-title">服务与支持</div>
        <div class="settings-services">
          <div class="service-row service-row-hot">
            <div class="service-icon">⚡</div>
            <div class="service-main">
              <div class="service-head"><div class="settings-name">一对一精调</div><span class="service-badge">作者亲自调</span></div>
              <div class="settings-desc">帧率不稳、1% Low 掉帧、画面发灰？由清约远程一对一精调。</div>
              <div class="service-actions">
                <button class="service-btn service-btn-primary" id="btnXianyu">一对一精调点我</button>
                <button class="link-btn" id="btnCopyXianyu">打不开？复制闲鱼口令</button>
              </div>
            </div>
          </div>
          <div class="service-row">
            <div class="service-icon service-icon-blue">!</div>
            <div class="service-main">
              <div class="service-head"><div class="settings-name">问题反馈</div></div>
              <div class="settings-desc">遇到优化失败、帧率异常或更新问题？写下现象并自动附带版本与系统信息。</div>
              <div class="service-actions">
                <button class="service-btn" id="btnFeedback">问题反馈</button>
                <span class="service-note">可复制内容或提交到 GitHub Issues</span>
              </div>
            </div>
          </div>
          <div class="service-row">
            <div class="service-icon service-icon-pink">♥</div>
            <div class="service-main">
              <div class="service-head"><div class="settings-name">打赏作者</div></div>
              <div class="settings-desc">如果清约调试 OS 帮到了你，欢迎请作者喝杯咖啡，支持持续更新。</div>
              <div class="service-actions">
                <button class="service-btn" id="btnDonate">打赏作者</button>
              </div>
            </div>
          </div>
        </div>
        <div class="settings-block-title">软件管理</div>
        <div class="settings-update">
          <div class="settings-update-head">
            <div><div class="settings-name">卸载 清约调试 OS</div><div class="settings-desc">打开卸载程序，可彻底删除软件本体、桌面和开始菜单快捷方式、开机启动项，以及设置、预设、反馈记录和备份数据。</div></div>
            <button class="soft-btn btn-xs" id="btnUninstallApp">卸载软件</button>
          </div>
        </div>
      </div>`,
      actions: [
        { label: '关闭', cls: 'btn-soft' },
        { label: '保存设置', cls: 'btn-primary', onClick: async () => {
            const autoStart = $('#setAutoStart') ? $('#setAutoStart').checked : false;
            const tray = $('#setTray') ? $('#setTray').checked : false;
            const saveRes = await api.saveSettings({ autoStart, tray, updateUrl: '' });
            if (saveRes && saveRes.ok) toast('设置已保存', 'success');
            else toast((saveRes && saveRes.error) || '保存设置失败', 'error');
          } }
      ]
    });
    const bindRow = (rowId, cbId) => {
      const row = document.getElementById(rowId);
      const cb = document.getElementById(cbId);
      if (!row || !cb) return;
      cb.addEventListener('change', () => { row.dataset.on = String(cb.checked); });
    };
    bindRow('rowAutoStart', 'setAutoStart');
    bindRow('rowTray', 'setTray');
    const refreshDirUI = () => {
      if ($('#setUpdateDirPath')) $('#setUpdateDirPath').textContent = currentUpdateDir;
      if ($('#setUpdateDirMode')) $('#setUpdateDirMode').textContent = customDir ? '自定义位置' : '默认下载文件夹';
      if ($('#resetUpdateDirWrap')) $('#resetUpdateDirWrap').style.display = customDir ? '' : 'none';
    };
    const btnCheck = $('#btnCheckUpdateInModal');
    if (btnCheck) btnCheck.addEventListener('click', () => runUpdateCheck(''));
    const btnChooseDir = $('#btnChooseUpdateDir');
    if (btnChooseDir) btnChooseDir.addEventListener('click', async () => {
      btnChooseDir.disabled = true;
      try {
        const pick = await api.chooseUpdateDir();
        if (!pick || !pick.ok || !pick.path) {
          if (pick && pick.error) toast(pick.error, 'error');
          return;
        }
        const saved = await api.saveSettings({ updateSaveDir: pick.path });
        if (!saved || !saved.ok) { toast((saved && saved.error) || '设置下载位置失败', 'error'); return; }
        currentUpdateDir = (saved.settings && saved.settings.effectiveUpdateSaveDir) || pick.path;
        customDir = !!(saved.settings && saved.settings.updateSaveDir);
        refreshDirUI();
        toast('更新包下载位置已更新', 'success');
      } finally {
        btnChooseDir.disabled = false;
      }
    });
    const btnOpenDir = $('#btnOpenUpdateDir');
    if (btnOpenDir) btnOpenDir.addEventListener('click', () => { if (currentUpdateDir) api.openPath(currentUpdateDir); });
    const btnResetDir = $('#btnResetUpdateDir');
    if (btnResetDir) btnResetDir.addEventListener('click', async () => {
      const saved = await api.saveSettings({ updateSaveDir: '' });
      if (!saved || !saved.ok) { toast((saved && saved.error) || '恢复默认下载位置失败', 'error'); return; }
      currentUpdateDir = (saved.settings && saved.settings.effectiveUpdateSaveDir) || s.defaultUpdateSaveDir || '';
      customDir = false;
      refreshDirUI();
      toast('已恢复默认下载文件夹', 'success');
    });
    const btnXianyu = $('#btnXianyu');
    if (btnXianyu) btnXianyu.addEventListener('click', () => api.openExternal(XIANYU_URL));
    const btnCopyXianyu = $('#btnCopyXianyu');
    if (btnCopyXianyu) btnCopyXianyu.addEventListener('click', async () => {
      const r = await api.copyText(XIANYU_SHARE_TEXT);
      if (r && r.ok) toast('闲鱼口令已复制，打开闲鱼粘贴即可', 'success');
      else toast('复制失败，请手动打开链接', 'error');
    });
    const btnFeedback = $('#btnFeedback');
    if (btnFeedback) btnFeedback.addEventListener('click', () => openFeedbackModal());
    const btnDonate = $('#btnDonate');
    if (btnDonate) btnDonate.addEventListener('click', () => openDonateModal());
    const btnUninstallApp = $('#btnUninstallApp');
    if (btnUninstallApp) btnUninstallApp.addEventListener('click', async () => {
      if (!api.uninstallApp) { toast('当前版本不支持在软件内启动卸载程序', 'error'); return; }
      const r = await api.uninstallApp();
      if (r && r.ok) toast('已打开卸载程序，请按提示确认', 'success');
      else toast((r && r.error) || '打开卸载程序失败', 'error');
    });
    if (opts.checkUpdate) setTimeout(() => runUpdateCheck(''), 200);
  }

  $('#btnSettings').addEventListener('click', () => openSettingsModal());
  if (api.onOpenSettings) api.onOpenSettings((data) => openSettingsModal(data || {}));

  // ------------------------------------------------------------------
  // Presets page
  // ------------------------------------------------------------------
  const NPI_PRESETS = [
    { key: '20系', name: '20 系预设', file: '20系.nip', tag: '老卡适配', desc: '适配 RTX 20 / GTX 16，DLSS SR 预设 3 + 70% 缩放，兼顾清晰度与帧率。', specs: { 'DLSS SR 预设': '3', 'DLSS 缩放': '70%', 'AF 过滤': '4×', '性能模式': '6' }, forSeries: ['rtx20'] },
    { key: '30系', name: '30 系预设', file: '30系.nip', tag: '本机推荐', desc: '适配 RTX 30 系（含天选3 的 3060 Laptop），DLSS SR 预设 11 + 50% 缩放，三角洲帧率优先。', specs: { 'DLSS SR 预设': '11', 'DLSS 缩放': '50%', 'AF 过滤': '4×', '性能模式': '6' }, forSeries: ['rtx30'] },
    { key: '40系', name: '40 系预设', file: '40系.nip', tag: '均衡', desc: '适配 RTX 40 系，DLSS SR 预设 11 + 60% 缩放，开启 8× AF 与 1 帧预渲染。', specs: { 'DLSS SR 预设': '11', 'DLSS 缩放': '60%', 'AF 过滤': '8×', '预渲染帧': '1' }, forSeries: ['rtx40'] },
    { key: '50系', name: '50 系预设', file: '50系.nip', tag: '新架构', desc: '适配 RTX 50 系，DLSS SR 预设 13 + 60% 缩放，8× AF 与 1 帧预渲染降低输入延迟。', specs: { 'DLSS SR 预设': '13', 'DLSS 缩放': '60%', 'AF 过滤': '8×', '预渲染帧': '1' }, forSeries: ['rtx50'] },
    { key: 'K模型DLAA', name: 'K 模型 DLAA', file: 'K模型DLAA.nip', tag: '画质优先', desc: 'K 模型 + 100% DLAA 原生抗锯齿，16× AF 与透明超采样拉满，画面最清晰。', specs: { 'DLSS SR 预设': '11', 'DLSS 缩放': '100%', 'AF 过滤': '16×', '预渲染帧': '1' }, forSeries: [] }
  ];

  function npiForCurrentSeries() {
    const s = state.detectedSeries || state.series;
    if (s === 'rtx30') return '30系';
    if (s === 'rtx40') return '40系';
    if (s === 'rtx50') return '50系';
    if (s === 'rtx20' || s === 'gtx10') return '20系';
    return null;
  }

  function comboSeriesInfo() {
    const s = state.detectedSeries || state.series;
    const map = {
      rtx30: { npi: '30系', prefix: '30 系', driver: '581.08', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: '30 系 · 三角洲完全体', chip: '为 30 系（3060 Laptop）定制' },
      rtx40: { npi: '40系', prefix: '40 系', driver: '595.97', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: '40 系 · 三角洲完全体', chip: '为 40 系甜点配置定制' },
      rtx50: { npi: '50系', prefix: '50 系', driver: '596.21', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: '50 系 · 三角洲完全体', chip: '为 50 系新架构定制' },
      rtx20: { npi: '20系', prefix: '20 系', driver: '576.88', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: '20 / 16 系 · 三角洲完全体', chip: '为老卡稳定低延迟定制' },
      gtx10: { npi: '20系', prefix: 'GTX 10', driver: '566.36', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: 'GTX 10 系 · 三角洲养老套', chip: '为 Pascal 老卡定制' }
    };
    return map[s] || { npi: null, prefix: '', driver: '', filter: 'fps', filterName: '仿 FPS（卓威风格）', title: '通用 · 竞技滤镜组合', chip: 'AMD / Intel 通用方案' };
  }

  function renderNpiGrid() {
    const wrap = $('#npiGrid');
    wrap.innerHTML = '';
    const cur = npiForCurrentSeries();
    NPI_PRESETS.forEach(p => {
      const card = document.createElement('div');
      card.className = 'npi-card' + (cur === p.key ? ' active' : '');
      const isRec = cur === p.key;
      const specsHtml = Object.entries(p.specs).map(([k, v]) => `<div class="npi-spec"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');
      card.innerHTML = `
        <div class="npi-head">
          <div class="npi-name">${esc(p.name)}</div>
          <span class="npi-tag ${isRec ? 'recommend' : ''}">${isRec ? '本机推荐' : esc(p.tag)}</span>
        </div>
        <div class="npi-desc">${esc(p.desc)}</div>
        <div class="npi-specs">${specsHtml}</div>
        <div class="npi-actions">
          <button class="btn btn-sm ${isRec ? 'btn-primary' : 'btn-soft'} btn-apply-npi" data-key="${esc(p.key)}">应用此预设</button>
          <span class="muted-note">${esc(p.file)}</span>
        </div>`;
      card.querySelector('.btn-apply-npi').addEventListener('click', () => applyNpiPreset(p.key));
      wrap.appendChild(card);
    });
    // 导入自定义卡片
    const custom = document.createElement('div');
    custom.className = 'npi-card';
    custom.style.borderStyle = 'dashed';
    custom.style.borderColor = 'rgba(20,20,22,0.14)';
    custom.style.background = 'rgba(255,255,255,0.55)';
    custom.innerHTML = `
      <div class="npi-head"><div class="npi-name">自定义预设</div><span class="npi-tag">.nip</span></div>
      <div class="npi-desc">导入别人分享或自己导出的 NVIDIA Profile Inspector 预设文件，同样通过网络静默导入。</div>
      <div class="npi-specs">
        <div class="npi-spec"><span>支持格式</span><span>.nip</span></div>
        <div class="npi-spec"><span>导入方式</span><span>NPI 静默</span></div>
      </div>
      <div class="npi-actions"><button class="btn btn-sm btn-soft" id="btnImportNipCard">选择 .nip 文件</button></div>`;
    custom.querySelector('#btnImportNipCard').addEventListener('click', importCustomNip);
    wrap.appendChild(custom);
  }

  async function applyNpiPreset(key) {
    toast(`正在应用「${key}」预设，请在弹出的 UAC 窗口点击“是”…`);
    const res = await api.applyPreset(key);
    if (res && res.ok) {
      toast(`「${key}」预设已应用到三角洲行动`, 'success');
      openModal({
        icon: '✓',
        title: `已应用 ${key} 预设`,
        sub: 'Delta Force · NVIDIA Profile Inspector',
        html: `<div>NVIDIA 驱动已为 <code>deltaforceclient-win64-shipping.exe</code> 写入专用 3D 配置。<br><br>如果游戏正在运行，请重启游戏；部分选项在切换分辨率或重新进入战局后生效。</div>`
      });
    } else {
      toast((res && res.error) || '应用预设失败', 'error');
    }
  }

  async function importCustomNip() {
    const res = await api.importCustomNip();
    if (res && res.cancelled) return;
    if (res && res.ok) toast(res.message || '自定义预设已导入', 'success');
    else toast((res && res.error) || '导入失败', 'error');
  }

  function renderComboGrid() {
    const wrap = $('#comboGrid');
    wrap.innerHTML = '';
    const cs = comboSeriesInfo();
    const isNv = isNvidia(state.detectedSeries || state.series);

    // 主推荐卡
    const main = document.createElement('div');
    main.className = 'combo-card dark';
    main.innerHTML = `
      <div class="combo-top">
        <span class="combo-kicker">完全体方案 · 最推荐</span>
        <span class="combo-badge">${esc(cs.chip)}</span>
      </div>
      <div class="combo-title">${esc(cs.title)}</div>
      <div class="combo-desc">${cs.driver ? `驱动 <b>${esc(cs.driver)}</b> + ` : ''}${isNv && cs.npi ? esc(cs.npi) + '.nip + ' : ''}${esc(cs.filterName)} + 12 项系统优化，把帧率、延迟和画面一次调到位。</div>
      <div class="combo-chips">
        ${cs.driver ? `<span class="combo-chip">驱动 ${esc(cs.driver)}</span>` : ''}
        ${isNv && cs.npi ? `<span class="combo-chip">${esc(cs.npi)}.nip</span>` : ''}
        <span class="combo-chip">${esc(cs.filterName)}</span>
        <span class="combo-chip">12 项系统优化</span>
      </div>
      <div class="combo-foot">
        <button class="btn btn-primary btn-run-combo" data-combo="main">一键应用（不含驱动安装）</button>
        <button class="btn btn-ghost-light btn-download-combo">${cs.driver ? '下载 ' + esc(cs.driver) : '前往官网'}</button>
      </div>`;
    main.querySelector('.btn-run-combo').addEventListener('click', (e) => runCombo('main', e.currentTarget));
    main.querySelector('.btn-download-combo').addEventListener('click', () => {
      if (cs.driver) startDownload('download', cs.driver);
      else api.openExternal(state.driverDb[state.series]?.detailUrl || 'https://www.nvidia.cn/geforce/drivers/');
    });
    wrap.appendChild(main);

    // 第二张：画质 DLAA
    const quality = document.createElement('div');
    quality.className = 'combo-card light';
    quality.innerHTML = `
      <div class="combo-top">
        <span class="combo-kicker">画质优先方案</span>
        <span class="combo-badge">${isNv ? 'NPI 预设' : '滤镜 + 优化'}</span>
      </div>
      <div class="combo-title">画质拉满 · K 模型 DLAA</div>
      <div class="combo-desc">${isNv ? 'K模型DLAA.nip（100% 缩放 + 16× AF）' : ''} + 护眼均衡滤镜 + 推荐系统优化，适合 40 / 50 系或想让远处轮廓更锐利清晰的玩家。</div>
      <div class="combo-chips">
        ${isNv ? '<span class="combo-chip">K模型DLAA.nip</span>' : ''}
        <span class="combo-chip">护眼均衡</span>
        <span class="combo-chip">推荐系统优化</span>
      </div>
      <div class="combo-foot">
        <button class="btn btn-primary btn-run-combo" data-combo="quality">一键应用</button>
        <span class="muted-note">${isNv ? '帧率略低于完全体方案' : 'AMD / Intel 跳过 NPI 步骤'}</span>
      </div>`;
    quality.querySelector('.btn-run-combo').addEventListener('click', (e) => runCombo('quality', e.currentTarget));
    wrap.appendChild(quality);

    // 第三张：桌面 ICC 滤镜（卓威 FPS1 · 满帧）
    const zowie = document.createElement('div');
    zowie.className = 'combo-card warm wide';
    zowie.innerHTML = `
      <div class="combo-top">
        <span class="combo-kicker">桌面同款 · ICC 精确曲线</span>
        <span class="combo-badge">卓威 FPS1 · 满帧</span>
      </div>
      <div class="combo-title">卓威 FPS1 · 满帧色彩套</div>
      <div class="combo-desc" style="max-width:78%">提取自你桌面「卓威FPS1电竞滤镜_满帧.icc」的 256 点 RGB 原版曲线（直接写入显卡 LUT，不是参数模拟）+ 12 项系统优化${isNv && cs.npi ? ` + ${esc(cs.npi)}.nip` : ''}，一键还原你在用的满帧观感。</div>
      <div class="combo-chips">
        <span class="combo-chip">卓威 FPS1 · 满帧 ICC</span>
        <span class="combo-chip">12 项系统优化</span>
        ${isNv && cs.npi ? `<span class="combo-chip">${esc(cs.npi)}.nip</span>` : ''}
        <span class="combo-chip">显卡 LUT 直写</span>
      </div>
      <div class="combo-foot">
        <button class="btn btn-primary btn-run-combo" data-combo="zowie">一键应用</button>
        <button class="btn btn-ghost-light btn-open-zowie">打开这个滤镜</button>
        <span class="muted-note" style="color:rgba(255,255,255,0.6);margin-left:4px">驱动仍需单独安装</span>
      </div>`;
    zowie.querySelector('.btn-run-combo').addEventListener('click', (e) => runCombo('zowie', e.currentTarget));
    zowie.querySelector('.btn-open-zowie').addEventListener('click', () => {
      switchPage('filter');
      selectFilterPreset('zowie-fps1');
      toast('已打开「卓威 FPS1 · 满帧」滤镜，可实时预览并应用到屏幕');
    });
    wrap.appendChild(zowie);
  }

  async function runCombo(kind, btn) {
    if (state.comboBusy) return;
    state.comboBusy = true;
    const cs = comboSeriesInfo();
    const isNv = isNvidia(state.detectedSeries || state.series) && !!cs.npi;
    const isZowie = kind === 'zowie';
    const filterKey = isZowie ? 'zowie-fps1' : (kind === 'main' ? cs.filter : 'eye');
    const filterPreset = state.filter.presets.find(p => p.key === filterKey)
      || state.filter.presets.find(p => p.key === 'fps') || state.filter.presets[0];
    const nipKey = isZowie ? cs.npi : (kind === 'main' ? cs.npi : 'K模型DLAA');
    const oldLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '正在应用…';
    const steps = [];

    // 1) 系统优化
    btn.textContent = '① 正在应用系统优化…';
    const allOn = {};
    OPT_ITEMS.forEach(it => { allOn[it.id] = true; });
    const optRes = await applyOptSelection(allOn, true);
    steps.push({ name: '系统优化（12 项）', ok: !!(optRes && optRes.ok), detail: optRes && optRes.ok ? '已应用，请留意 HAGS 需重启' : (optRes && optRes.error) || '失败或被取消' });

    // 2) NPI 预设
    if (isNv) {
      btn.textContent = `② 正在应用 ${nipKey}.nip…`;
      const npiRes = await api.applyPreset(nipKey);
      steps.push({ name: `NPI 预设 ${nipKey}.nip`, ok: !!(npiRes && npiRes.ok), detail: npiRes && npiRes.ok ? '已写入三角洲专用配置' : (npiRes && npiRes.error) || '失败或被取消' });
    } else {
      steps.push({ name: 'NPI 预设', ok: true, detail: '非 NVIDIA 显卡，已自动跳过' });
    }

    // 3) 滤镜
    btn.textContent = '③ 正在应用屏幕滤镜…';
    state.filter.key = filterPreset.key;
    state.filter.params = { ...filterPreset.params };
    state.filter.curves = filterPreset.curves
      ? { r: filterPreset.curves.r.slice(), g: filterPreset.curves.g.slice(), b: filterPreset.curves.b.slice() }
      : null;
    state.filter.dirtyCustom = false;
    renderFilterPresets();
    updateSliderValues();
    updatePreview();
    const filterPayload = { ...filterPreset.params };
    if (state.filter.curves) filterPayload.curves = state.filter.curves;
    const fRes = await api.applyFilter(filterPayload);
    steps.push({
      name: `滤镜 ${filterPreset.name}（${filterPreset.sub}）`, ok: !!(fRes && fRes.ok),
      detail: fRes && fRes.ok ? (filterPreset.curves ? 'ICC 精确曲线已写入显卡 LUT' : '已应用到屏幕 Gamma') : (fRes && fRes.error) || '失败'
    });

    btn.disabled = false;
    btn.textContent = oldLabel;
    state.comboBusy = false;

    const allOk = steps.every(s => s.ok);
    const comboTitle = isZowie ? '卓威 FPS1 · 满帧色彩套' : (kind === 'main' ? cs.title : '画质拉满 · K 模型 DLAA');
    const html = steps.map(s => `<div class="res-step"><span class="${s.ok ? 'res-ok' : 'res-fail'}">${s.ok ? '✓' : '✕'}</span><span><b>${esc(s.name)}</b>：${esc(s.detail)}</span></div>`).join('') +
      `<div style="margin-top:10px;padding:10px 12px;background:#f6f7f9;border-radius:12px;font-size:12px;color:#555;">${cs.driver ? `驱动 <b>${esc(cs.driver)}</b> 需要单独安装：在上方“驱动”页点击“下载并清洁安装”，也可直接点完全体卡片上的“下载 ${esc(cs.driver)}”。` : '驱动请前往显卡官网下载最新 WHQL 版本。'}</div>`;
    openModal({
      icon: allOk ? '✓' : '!',
      title: allOk ? '一键预设应用完成' : '部分步骤未完成',
      sub: comboTitle,
      html,
      actions: [{ label: '知道了', cls: 'btn-primary' }]
    });
    if (allOk) toast('一键预设已全部应用', 'success');
  }

  $('#btnImportNip').addEventListener('click', importCustomNip);

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  async function init() {
    // filter defaults + builtin ICC preset + user custom presets
    await loadFilterPresets();
    state.filter.key = 'fps';
    state.filter.params = { ...FILTER_PRESETS[0].params };
    state.filter.curves = null;
    renderFilterPresets();
    renderSliders();
    updatePreview();

    // optimize initial
    await reloadOptState(true);

    // hardware
    await loadHardware();
    await syncCleanInstallState();
    renderComboGrid();
    renderNpiGrid();

    // re-render combos after hardware loaded (already after)

    // recalc indicator after layout
    requestAnimationFrame(() => positionIndicator());

    // re-render combos if series changed manually on driver page? handled by switch to presets
    navItems.forEach(b => b.addEventListener('click', () => {
      if (b.dataset.target === 'presets') { renderComboGrid(); renderNpiGrid(); }
    }));
  }

  // 优化页首次渲染时若硬件尚未加载不影响；启动
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();