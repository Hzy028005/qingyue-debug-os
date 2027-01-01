const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { execFile, execFileSync, spawn } = require('child_process');

let mainWindow = null;
let tray = null;
let isQuitting = false;
const activeDownloads = new Map();

// 单实例锁：只允许一个清约调试 OS 后台进程 / 托盘图标；重复打开会唤醒已有窗口
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
app.on('second-instance', (_event, commandLine) => {
  // 开机自启（--minimized）遇到已有实例时不弹窗，只让已有实例保持后台
  if (Array.isArray(commandLine) && commandLine.includes('--minimized')) return;
  if (app.isReady()) showMainWindow();
});

// 应用设置（开机启动 / 托盘 / 更新源 / 更新包下载位置）
const appSettings = { autoStart: false, tray: true, updateUrl: '', updateSaveDir: '' };
function settingsFilePath() { return path.join(app.getPath('userData'), 'settings.json'); }
function loadAppSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8'));
    if (raw && typeof raw === 'object') {
      if (typeof raw.autoStart === 'boolean') appSettings.autoStart = raw.autoStart;
      if (typeof raw.tray === 'boolean') appSettings.tray = raw.tray;
      if (typeof raw.updateUrl === 'string') appSettings.updateUrl = raw.updateUrl.slice(0, 500);
      if (typeof raw.updateSaveDir === 'string') appSettings.updateSaveDir = raw.updateSaveDir.slice(0, 1000);
    }
  } catch (_) {}
}
function saveAppSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFilePath()), { recursive: true });
    fs.writeFileSync(settingsFilePath(), JSON.stringify(appSettings, null, 2), 'utf8');
  } catch (_) {}
}
function defaultUpdateSaveDir() { return app.getPath('downloads'); }
function getUpdateSaveDir() {
  const custom = String(appSettings.updateSaveDir || '').trim();
  if (!custom) return defaultUpdateSaveDir();
  try {
    const dir = path.resolve(custom);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (_) {
    return defaultUpdateSaveDir();
  }
}
// 旧版更新器可能不会删除下载包；新版首次启动时顺手清理同版本的残留更新包
function cleanupCurrentVersionPackages() {
  try {
    const escVer = app.getVersion().replace(/\./g, '\\.');
    const re = new RegExp('^(?:清约调试OS|QingyueDebugOS|OS)-v?' + escVer + '-win64\\.zip$', 'i');
    const dirs = new Set([getUpdateSaveDir(), defaultUpdateSaveDir()].map(d => path.resolve(d)));
    for (const dir of dirs) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (_) { continue; }
      for (const name of names) {
        if (!re.test(name)) continue;
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
      }
    }
  } catch (_) {}
}
function loginArgs() {
  return process.defaultApp ? [path.resolve(process.argv[1]), '--minimized'] : ['--minimized'];
}
function getAutoStartState() {
  try { return !!app.getLoginItemSettings({ path: process.execPath, args: loginArgs() }).openAtLogin; }
  catch (_) { return !!appSettings.autoStart; }
}
function applyAutoStart(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath, args: loginArgs() });
    appSettings.autoStart = !!enabled;
    return true;
  } catch (_) { return false; }
}

// 安装版在自动更新替换程序目录后，同步“Windows 设置 → 应用”里的版本号和图标信息
function syncInstalledAppRegistry() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QingyueDebugOS';
    let out = '';
    try {
      out = execFileSync('reg.exe', ['query', regKey, '/v', 'InstallLocation'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
    } catch (_) { return; }
    const m = out.match(/InstallLocation\s+REG_SZ\s+(.+)/i);
    if (!m) return;
    const installedDir = path.resolve(m[1].trim().replace(/^"|"$/g, ''));
    const exeDir = path.resolve(path.dirname(process.execPath));
    if (installedDir.toLowerCase() !== exeDir.toLowerCase()) return;
    const uninstaller = path.join(exeDir, '卸载 清约调试 OS.exe');
    const setValue = (name, data) => {
      try {
        execFileSync('reg.exe', ['add', regKey, '/v', name, '/t', 'REG_SZ', '/d', data, '/f'], { windowsHide: true, timeout: 3000 });
      } catch (_) {}
    };
    setValue('DisplayVersion', app.getVersion());
    setValue('DisplayIcon', `"${process.execPath}",0`);
    setValue('InstallLocation', exeDir);
    setValue('UninstallString', `"${uninstaller}"`);
    setValue('QuietUninstallString', `"${uninstaller}"`);
  } catch (_) {}
}

function showMainWindow() {
  if (!app.isReady()) return;
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.show();
  mainWindow.focus();
  // Windows 下从托盘/后台再次打开时，强制把窗口提到最前
  try {
    mainWindow.setAlwaysOnTop(true);
    mainWindow.setAlwaysOnTop(false);
    mainWindow.moveTop();
  } catch (_) {}
}
function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return showMainWindow();
  if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide();
  else showMainWindow();
}
function syncTray() {
  if (appSettings.tray) {
    if (!tray) {
      try {
        tray = new Tray(path.join(__dirname, 'assets', 'icon.ico'));
        tray.setToolTip('清约调试 OS · 游戏性能调试中心');
        tray.on('click', () => toggleMainWindow());
        tray.on('double-click', () => showMainWindow());
      } catch (_) { tray = null; return; }
    }
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '开机启动', type: 'checkbox', checked: getAutoStartState(), click: (item) => {
        applyAutoStart(item.checked); saveAppSettings(); syncTray();
      } },
      { label: '设置…', click: () => { showMainWindow(); if (mainWindow) mainWindow.webContents.send('app:openSettings', {}); } },
      { label: '检查更新', click: () => { showMainWindow(); if (mainWindow) mainWindow.webContents.send('app:openSettings', { checkUpdate: true }); } },
      { type: 'separator' },
      { label: '退出清约调试 OS', click: () => { isQuitting = true; app.quit(); } }
    ]));
  } else if (tray) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
}

function createWindow() {
  const startHidden = process.argv.includes('--minimized') && appSettings.tray;
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1080,
    minHeight: 720,
    frame: false,
    backgroundColor: '#F3F3F5',
    icon: fs.existsSync(path.join(__dirname, 'assets', 'icon.ico')) ? path.join(__dirname, 'assets', 'icon.ico') : undefined,
    show: false,
    title: '清约调试 OS',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => { if (!startHidden) mainWindow.show(); });

  mainWindow.on('maximize', () => mainWindow.webContents.send('window:state', { maximized: true }));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:state', { maximized: false }));
  mainWindow.on('close', (e) => {
    if (!isQuitting && appSettings.tray) { e.preventDefault(); mainWindow.hide(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.qingyue.debugos');
  loadAppSettings();
  syncInstalledAppRegistry();
  syncTray();
  createWindow();
  setTimeout(cleanupCurrentVersionPackages, 1500);
  setTimeout(cleanupOldCleanInstallTemp, 4000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 退出时自动还原屏幕 Gamma，避免滤镜残留
app.on('before-quit', () => {
  isQuitting = true;
  try {
    const exe = path.join(__dirname, 'resources', 'tools', 'GammaTool.exe');
    if (fs.existsSync(exe)) execFileSync(exe, ['reset'], { windowsHide: true, timeout: 3000 });
  } catch (_) {}
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function runPS(script, timeout = 60000) {
  return new Promise((resolve) => {
    const full = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\n" + script;
    const encoded = Buffer.from(full, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout,
      windowsHide: true
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code || 1) : 0, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function parseJsonOutput(res, fallback) {
  if (res && res.stdout) {
    const text = res.stdout.trim();
    try { return JSON.parse(text); } catch (e) { /* ignore */ }
    const idx = Math.max(text.indexOf('{'), text.indexOf('['));
    if (idx >= 0) {
      try { return JSON.parse(text.slice(idx)); } catch (e) { /* ignore */ }
    }
  }
  return fallback;
}

function resourcePath(...parts) {
  return path.join(__dirname, 'resources', ...parts);
}

// ---------------------------------------------------------------------------
// Driver database  (deliberately different from the archive's 581.80/580.97/591.86)
// ---------------------------------------------------------------------------

const DRIVER_DB = {
  rtx50: {
    label: 'RTX 50 系',
    version: '596.21',
    backup: '581.08',
    tag: '新架构稳定版',
    note: '50 系口碑最好的新版分支，帧时间平滑、DLSS 4.5 支持完整；三角洲高帧场景优先。',
    warning: '避坑 595.71、610.88（社区反馈蓝屏 / 闪烁 / 着色器阶段闪退较多）',
    detailUrl: 'https://www.nvidia.cn/drivers/details/267161/'
  },
  rtx40: {
    label: 'RTX 40 系',
    version: '595.97',
    backup: '576.88',
    tag: 'R595 修复版',
    note: '40 系适配的 R595 分支后期 WHQL 版本，修复 DLSS FG 稳定性与纹理异常，帧时间平滑，适合三角洲 1080P/2K 高刷。',
    warning: '避坑 595.71、610.88 与 572.xx 系列（OBS 串流易蓝屏）',
    detailUrl: 'https://www.nvidia.com/en-us/drivers/details/265874/'
  },
  rtx30: {
    label: 'RTX 30 系',
    version: '581.08',
    backup: '576.88',
    tag: '三角洲推荐',
    note: '3060 Laptop 实测推荐：581.08 在三角洲行动中驱动开销低、1% Low 更稳，兼容 DLSS 与 Smooth Motion。',
    warning: '装完驱动后关闭 NVIDIA App 自动更新，避免被推到新版',
    detailUrl: 'https://www.nvidia.cn/geforce/drivers/details/252937/'
  },
  rtx20: {
    label: 'RTX 20 / GTX 16 系',
    version: '576.88',
    backup: '566.36',
    tag: '低延迟稳定版',
    note: 'FPS 圈长期推荐的稳定分支，延迟低、帧时间曲线平滑；老卡不必追最新。',
    warning: '老卡不建议升级到 62x 新驱动，提升小且易掉帧',
    detailUrl: 'https://www.nvidia.cn/geforce/drivers/'
  },
  gtx10: {
    label: 'GTX 10 系',
    version: '566.36',
    backup: '',
    tag: '养老驱动',
    note: '网咖大量使用的养老版本，nvlddmkm 报错少、兼容性好，适合 Pascal 长期养老。',
    warning: '若游戏强制要求新驱动特性，可再考虑 576.88',
    detailUrl: 'https://www.nvidia.cn/geforce/drivers/'
  },
  amd: {
    label: 'AMD Radeon',
    version: '官方 WHQL',
    backup: '',
    tag: '官方推荐',
    note: 'RX 6000 / 7000 系列建议前往 AMD 官网下载最新 WHQL 推荐版；A 卡不套用 N 卡版本号。',
    warning: '安装时勾选“恢复出厂设置”即可实现清洁安装',
    detailUrl: 'https://www.amd.com/zh-hans/support/download/drivers.html'
  },
  intel: {
    label: 'Intel Arc / 核显',
    version: '官方最新',
    backup: '',
    tag: 'OEM 认证',
    note: 'Intel Arc 独立显卡使用 Intel 官网驱动；笔记本核显优先使用华硕等 OEM 认证版本。',
    warning: '核显用户不建议单独追新，保持 OEM 版本最稳',
    detailUrl: 'https://www.intel.cn/content/www/cn/zh/download-center/home.html'
  }
};

function driverDownloadUrls(version, laptop) {
  if (!/^\d{3}\.\d{2}$/.test(version)) return null;
  const variant = laptop ? 'notebook' : 'desktop';
  const file = `${version}-${variant}-win10-win11-64bit-international-dch-whql.exe`;
  return {
    file,
    urls: [
      `https://cn.download.nvidia.cn/Windows/${version}/${file}`,
      `https://us.download.nvidia.com/Windows/${version}/${file}`
    ]
  };
}

// ---------------------------------------------------------------------------
// system info
// ---------------------------------------------------------------------------

ipcMain.handle('system:getInfo', async () => {
  const ps = `
$ErrorActionPreference = 'SilentlyContinue'
$gpus = @(Get-CimInstance Win32_VideoController | Where-Object {
  $_.Name -and $_.Name -notmatch 'Microsoft Basic|Remote Display|Citrix|VMware|Parsec|Virtual|Meta '
} | ForEach-Object {
  $date = ''
  if ($_.DriverDate) { try { $date = ([datetime]$_.DriverDate).ToString('yyyy-MM-dd') } catch {} }
  $vram = 0
  if ($_.AdapterRAM) { try { $vram = [math]::Round([double]$_.AdapterRAM / 1GB, 1) } catch {} }
  [PSCustomObject]@{
    name = [string]$_.Name
    driverVersion = [string]$_.DriverVersion
    driverDate = $date
    vramGb = $vram
    pnpId = [string]$_.PNPDeviceID
    status = [string]$_.Status
    width = [int]$_.CurrentHorizontalResolution
    height = [int]$_.CurrentVerticalResolution
    refresh = [int]$_.CurrentRefreshRate
  }
})
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$biosDate = ''
if ($bios.ReleaseDate) { try { $biosDate = ([datetime]$bios.ReleaseDate).ToString('yyyy-MM-dd') } catch {} }
$virt = $false
try { if ($null -ne $cpu.VirtualizationFirmwareEnabled) { $virt = [bool]$cpu.VirtualizationFirmwareEnabled } } catch {}
$hyperv = $false
try { if ($null -ne $cs.HypervisorPresent) { $hyperv = [bool]$cs.HypervisorPresent } } catch {}
$battery = @(Get-CimInstance Win32_Battery).Count
$isLaptop = ($cs.PCSystemType -eq 2) -or ($battery -gt 0)
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$primaryGpu = $gpus | Sort-Object { if ($_.name -match 'NVIDIA|AMD|Radeon|Arc') { 0 } else { 1 } } | Select-Object -First 1
$refresh = 0; $resW = 0; $resH = 0
if ($primaryGpu) { $refresh = $primaryGpu.refresh; $resW = $primaryGpu.width; $resH = $primaryGpu.height }
[PSCustomObject]@{
  gpus = $gpus
  cpu = ([string]$cpu.Name).Trim()
  cpuManufacturer = ([string]$cpu.Manufacturer).Trim()
  cores = [int]$cpu.NumberOfCores
  threads = [int]$cpu.NumberOfLogicalProcessors
  cpuMaxClock = [int]$cpu.MaxClockSpeed
  socket = ([string]$cpu.SocketDesignation).Trim()
  virtFirmware = [bool]$virt
  hypervisor = [bool]$hyperv
  boardVendor = ([string]$bb.Manufacturer).Trim()
  boardProduct = ([string]$bb.Product).Trim()
  boardVersion = ([string]$bb.Version).Trim()
  biosVersion = ([string]$bios.SMBIOSBIOSVersion).Trim()
  biosDate = $biosDate
  ramGb = if ($cs.TotalPhysicalMemory) { [math]::Round([double]$cs.TotalPhysicalMemory / 1GB, 1) } else { 0 }
  os = [string]$os.Caption
  build = [string]$os.BuildNumber
  host = [string]$env:COMPUTERNAME
  isLaptop = [bool]$isLaptop
  isAdmin = [bool]$isAdmin
  width = $resW
  height = $resH
  refresh = $refresh
} | ConvertTo-Json -Depth 5 -Compress
`;
  const res = await runPS(ps);
  const info = parseJsonOutput(res, null);
  if (!info) return { ok: false, error: res.stderr || res.stdout || '无法读取硬件信息' };
  // nvidia-smi 能读到真实显存容量（WMI AdapterRAM 在 4GB 以上会截断）
  try {
    const smi = await new Promise((resolve) => {
      execFile('nvidia-smi.exe', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
        resolve(err ? null : String(stdout || '').trim());
      });
    });
    if (smi) {
      const mb = parseFloat(smi.split(/\r?\n/)[0]);
      if (isFinite(mb) && mb > 0 && info.gpus && info.gpus.length) {
        const ng = (info.gpus || []).find(g => /NVIDIA/i.test(g.name));
        if (ng) ng.vramGb = Math.round((mb / 1024) * 10) / 10;
      }
    }
  } catch (_) {}
  return { ok: true, info, driverDb: DRIVER_DB };
});

// ---------------------------------------------------------------------------
// driver download + clean install
// ---------------------------------------------------------------------------

function sendDownloadProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('driver:progress', payload);
  }
}

const defaultDownloadHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': '*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Referer': 'https://www.nvidia.cn/'
};
const cancelledDriverDownloads = new Set();
const PART_META_SUFFIX = '.part.json';

function driverPartMetaPath(part) { return part + PART_META_SUFFIX; }
function readDriverPartMeta(part) {
  try {
    const raw = JSON.parse(fs.readFileSync(driverPartMetaPath(part), 'utf8'));
    if (raw && typeof raw === 'object') {
      return { total: Number(raw.total) || 0, url: String(raw.url || ''), updatedAt: Number(raw.updatedAt) || 0 };
    }
  } catch (_) {}
  return { total: 0, url: '', updatedAt: 0 };
}
function writeDriverPartMeta(part, meta) {
  try { fs.writeFileSync(driverPartMetaPath(part), JSON.stringify(meta), 'utf8'); } catch (_) {}
}
function removeFileQuietly(p) {
  try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (_) {}
}
function isValidDriverInstaller(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size < 50 * 1024 * 1024) return false;
    const fd = fs.openSync(p, 'r');
    const head = Buffer.alloc(2);
    fs.readSync(fd, head, 0, 2, 0);
    fs.closeSync(fd);
    return head.toString('ascii') === 'MZ';
  } catch (_) { return false; }
}

function downloadOnce(url, destPart, id, redirects = 0, onProgress = sendDownloadProgress, headers = null, idleTimeoutMs = 45000, startOffset = 0, knownTotal = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('重定向次数过多'));
    let parsedUrl;
    try { parsedUrl = new URL(url); } catch (_) { return reject(new Error('下载地址格式无效')); }
    if (!/^https?:$/.test(parsedUrl.protocol)) return reject(new Error('只支持 http / https 下载'));
    const mod = parsedUrl.protocol === 'https:' ? https : require('http');
    const reqHeaders = Object.assign({}, headers || defaultDownloadHeaders);
    if (startOffset > 0) reqHeaders.Range = 'bytes=' + startOffset + '-';
    let settled = false;
    let out = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      activeDownloads.delete(id);
      try { req.destroy(); } catch (_) {}
      try { if (out) out.destroy(); } catch (_) {}
      reject(err);
    };
    const req = mod.get(parsedUrl, { headers: reqHeaders }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, parsedUrl).toString();
        settled = true;
        activeDownloads.delete(id);
        return downloadOnce(next, destPart, id, redirects + 1, onProgress, headers, idleTimeoutMs, startOffset, knownTotal).then(resolve, reject);
      }
      if (res.statusCode === 416) {
        res.resume();
        return fail(new Error('HTTP 416'));
      }
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        return fail(new Error('HTTP ' + res.statusCode));
      }
      let offset = 0;
      let total = knownTotal || 0;
      if (res.statusCode === 206) {
        offset = startOffset;
        const cr = String(res.headers['content-range'] || '');
        const mt = cr.match(/\/(\d+)\s*$/);
        if (mt) total = parseInt(mt[1], 10) || total;
        const mo = cr.match(/bytes\s+(\d+)-/i);
        if (mo) offset = parseInt(mo[1], 10) || offset;
        else total = total || (offset + (parseInt(res.headers['content-length'] || '0', 10) || 0));
      } else {
        // 服务器不支持 Range，只能从头覆盖写入
        offset = 0;
        total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      }
      if (offset > 0 && knownTotal && offset !== startOffset) {
        // Content-Range 起点与请求不一致，视为无法续传
        res.resume();
        return fail(new Error('服务器返回的续传区间不匹配'));
      }
      let received = offset;
      let lastTick = 0;
      out = fs.createWriteStream(destPart, { flags: res.statusCode === 206 ? 'a' : 'w' });
      activeDownloads.set(id, { req, res, out, received, total });
      res.on('data', (chunk) => {
        received += chunk.length;
        const now = Date.now();
        const act = activeDownloads.get(id);
        if (act) { act.received = received; act.total = total; }
        if (now - lastTick > 150 || (total && received >= total)) {
          lastTick = now;
          onProgress({
            id, status: 'downloading', received, total,
            resuming: offset > 0,
            percent: total ? Math.min(100, (received / total) * 100) : 0
          });
        }
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          if (settled) return;
          if (!total) total = received;
          if (total && received < total) return fail(new Error('下载连接提前结束（' + received + '/' + total + '）'));
          settled = true;
          activeDownloads.delete(id);
          onProgress({ id, status: 'done', received, total, percent: 100 });
          resolve({ received, total });
        });
      });
      res.on('error', (err) => fail(err));
      out.on('error', (err) => fail(err));
    });
    req.on('error', (err) => fail(err));
    req.setTimeout(idleTimeoutMs, () => req.destroy(new Error('连接超时')));
    activeDownloads.set(id, { req });
  });
}

ipcMain.handle('driver:download', async (event, opts) => {
  const { id, version, laptop, filename } = opts || {};
  const built = driverDownloadUrls(version, !!laptop);
  if (!built) return { ok: false, error: '该推荐项没有自动下载链接，请前往官网' };
  const fileName = filename || built.file;
  const dest = path.join(app.getPath('downloads'), fileName);
  const part = dest + '.part';
  const metaPath = driverPartMetaPath(part);
  cancelledDriverDownloads.delete(id);

  // 已下载完整的安装包直接复用，避免重下约 900MB 驱动
  if (isValidDriverInstaller(dest)) {
    const size = fs.statSync(dest).size;
    sendDownloadProgress({ id, status: 'done', received: size, total: size, percent: 100, cached: true });
    return { ok: true, path: dest, size, cached: true };
  }
  if (fs.existsSync(dest)) removeFileQuietly(dest);

  let meta = readDriverPartMeta(part);
  // 上次已经下完但尚未改名的情况
  if (fs.existsSync(part)) {
    const partSize = fs.statSync(part).size;
    if (meta.total && partSize === meta.total && isValidDriverInstaller(part)) {
      try { fs.renameSync(part, dest); } catch (_) {}
      removeFileQuietly(metaPath);
      if (isValidDriverInstaller(dest)) {
        const size = fs.statSync(dest).size;
        sendDownloadProgress({ id, status: 'done', received: size, total: size, percent: 100, cached: true });
        return { ok: true, path: dest, size, cached: true };
      }
    }
    if (meta.total && partSize > meta.total) {
      removeFileQuietly(part); removeFileQuietly(metaPath); meta = { total: 0, url: '', updatedAt: 0 };
    }
  }

  let lastErr = null;
  for (const url of built.urls) {
    if (cancelledDriverDownloads.has(id)) break;
    let existing = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (meta.total && existing === meta.total && existing > 0) {
      try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch (_) {}
      try { fs.renameSync(part, dest); } catch (_) {}
      if (isValidDriverInstaller(dest)) {
        removeFileQuietly(metaPath);
        const size = fs.statSync(dest).size;
        sendDownloadProgress({ id, status: 'done', received: size, total: size, percent: 100, cached: true });
        return { ok: true, path: dest, size, cached: true };
      }
    }
    let metaLastWrite = 0;
    const onProg = (p) => {
      sendDownloadProgress(p);
      if (p.total && (p.total !== meta.total || Date.now() - metaLastWrite > 1200)) {
        meta = { total: p.total, url, updatedAt: Date.now() };
        writeDriverPartMeta(part, meta);
        metaLastWrite = Date.now();
      }
    };
    try {
      sendDownloadProgress({
        id, status: 'connecting', received: existing, total: meta.total || 0,
        resuming: existing > 0,
        percent: meta.total ? Math.min(99, (existing / meta.total) * 100) : 0
      });
      const result = await downloadOnce(url, part, id, 0, onProg, null, 45000, existing, meta.total || 0);
      if (!result.total || result.received < 50 * 1024 * 1024) throw new Error('安装包大小异常，可能下载不完整');
      try {
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        fs.renameSync(part, dest);
        removeFileQuietly(metaPath);
        return { ok: true, path: dest, size: fs.statSync(dest).size, resumedFrom: existing };
      } catch (renameErr) {
        lastErr = renameErr;
        break;
      }
    } catch (e) {
      lastErr = e;
      if (cancelledDriverDownloads.has(id)) break;
      // HTTP 416 说明本地分段与远端不一致，清掉分段后换源从头下载
      if (/HTTP 416/.test(String(e && e.message))) {
        removeFileQuietly(part); removeFileQuietly(metaPath); meta = { total: 0, url: '', updatedAt: 0 };
      }
      // 其它错误保留 .part 与 meta，下一次点击可断点续传
    }
  }
  if (cancelledDriverDownloads.has(id)) {
    const received = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const total = readDriverPartMeta(part).total || meta.total || 0;
    cancelledDriverDownloads.delete(id);
    sendDownloadProgress({ id, status: 'cancelled', received, total, percent: total ? Math.min(99, received / total * 100) : 0, canResume: received > 0 });
    return { ok: false, cancelled: true, error: '已暂停下载', canResume: received > 0, received, total };
  }
  const receivedLeft = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const totalLeft = readDriverPartMeta(part).total || meta.total || 0;
  const errText = String(lastErr && lastErr.message || lastErr || '未知错误');
  sendDownloadProgress({ id, status: 'error', error: errText, received: receivedLeft, total: totalLeft, percent: totalLeft ? Math.min(99, receivedLeft / totalLeft * 100) : 0, canResume: receivedLeft > 0 });
  return {
    ok: false,
    error: '下载失败：' + errText + (receivedLeft > 0 ? '。已保留 ' + Math.round(receivedLeft / 1024 / 1024) + ' MB 已下载内容，再次点击可从断点继续' : '，可在官网手动下载'),
    canResume: receivedLeft > 0, received: receivedLeft, total: totalLeft
  };
});

ipcMain.handle('driver:cancel', async (event, id) => {
  const d = activeDownloads.get(id);
  cancelledDriverDownloads.add(id);
  let received = 0, total = 0;
  if (d) {
    received = d.received || 0;
    total = d.total || 0;
    try { if (d.out) d.out.destroy(); } catch (_) {}
    try { if (d.req) d.req.destroy(new Error('已暂停下载')); } catch (_) {}
    activeDownloads.delete(id);
    sendDownloadProgress({ id, status: 'cancelled', received, total, percent: total ? Math.min(99, received / total * 100) : 0, canResume: true });
  } else {
    sendDownloadProgress({ id, status: 'cancelled', received: 0, total: 0, percent: 0, canResume: false });
  }
  return { ok: true, received, total };
});

ipcMain.handle('driver:pickInstaller', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 NVIDIA 驱动安装包',
    properties: ['openFile'],
    filters: [{ name: 'NVIDIA 安装程序', extensions: ['exe'] }]
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  return { ok: true, path: result.filePaths[0] };
});

function newestDownloadedDriver() {
  try {
    const dir = app.getPath('downloads');
    const files = fs.readdirSync(dir)
      .filter(f => /^\d{3}\.\d{2}-(desktop|notebook)-win10-win11-64bit.*\.exe$/i.test(f))
      .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    if (files.length) return path.join(dir, files[0].f);
  } catch (_) {}
  return null;
}

// ---------------------------------------------------------------------------
// 后台自动清洁安装（进度回传 + 静默安装，无需逐项点击）
// ---------------------------------------------------------------------------
let cleanInstallState = null;
function cleanInstallCheckpointPath() {
  return path.join(app.getPath('userData'), 'clean-install-checkpoint.json');
}
function clearCleanInstallCheckpoint() {
  try { removeFileQuietly(cleanInstallCheckpointPath()); } catch (_) {}
}
// 清理 3 天前遗留的清洁安装临时目录（仅限本应用 %TEMP%\qingyue-clean-install 下的子目录）
function cleanupOldCleanInstallTemp() {
  try {
    const root = path.resolve(app.getPath('temp'), 'qingyue-clean-install');
    if (!root || !fs.existsSync(root)) return;
    const keep = new Set();
    if (cleanInstallState && cleanInstallState.tempDir) keep.add(path.resolve(cleanInstallState.tempDir));
    const cp = loadCleanInstallCheckpoint();
    if (cp && cp.tempDir) keep.add(path.resolve(cp.tempDir));
    const cutoff = Date.now() - 3 * 24 * 3600 * 1000;
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const full = path.resolve(root, ent.name);
      if (path.dirname(full) !== root) continue;
      if (keep.has(full)) continue;
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (st.mtimeMs < cutoff) { try { fs.rmSync(full, { recursive: true, force: true }); } catch (_) {} }
    }
  } catch (_) {}
}
function saveCleanInstallCheckpoint(state) {
  if (!state || !state.installer) return;
  try {
    const cpPath = cleanInstallCheckpointPath();
    fs.mkdirSync(path.dirname(cpPath), { recursive: true });
    fs.writeFileSync(cpPath, JSON.stringify({
      id: state.id,
      installer: state.installer,
      installerName: state.installerName || path.basename(state.installer),
      startedAt: state.startedAt || Date.now(),
      status: state.status === 'paused' ? 'paused' : (state.status === 'running' ? 'running' : 'error'),
      stage: state.stage || 'error',
      percent: Math.max(0, Math.min(99, Math.round(state.percent || 0))),
      message: state.message || '',
      exitCode: state.exitCode == null ? null : state.exitCode,
      error: state.error || '',
      tempDir: state.tempDir || '',
      resumeFrom: Math.max(0, Math.min(99, Math.round(state.resumeFrom || state.percent || 0))),
      updatedAt: Date.now()
    }, null, 2), 'utf8');
  } catch (_) {}
}
function loadCleanInstallCheckpoint() {
  try {
    const cpPath = cleanInstallCheckpointPath();
    if (!fs.existsSync(cpPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cpPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object') { clearCleanInstallCheckpoint(); return null; }
    return raw;
  } catch (_) { return null; }
}
function stateFromCheckpoint(cp) {
  if (!cp || !cp.installer) return null;
  if (!fs.existsSync(cp.installer)) { clearCleanInstallCheckpoint(); return null; }
  const pct = Math.max(1, Math.min(99, Number(cp.percent) || 0));
  const wasPaused = cp.status === 'paused';
  const msg = wasPaused
    ? (cp.message || `安装已暂停在 ${Math.round(pct)}%，安装包与进度已保留，点击「继续安装」直接接着安装，不会重新下载。`)
    : (cp.status === 'running'
      ? `上次安装意外中断在 ${Math.round(pct)}%，安装包与进度已保留，点击「继续安装」直接接着安装，不会重新下载。`
      : (cp.message || `上次安装未完成（停在 ${Math.round(pct)}%），安装包与进度已保留，点击「继续安装」直接接着安装，不会重新下载。`));
  return {
    id: cp.id || ('ci-' + Date.now()),
    installer: cp.installer,
    installerName: cp.installerName || path.basename(cp.installer),
    startedAt: cp.startedAt || Date.now(),
    elevatedAt: 0,
    wrapperPid: null,
    status: wasPaused ? 'paused' : 'error',
    stage: wasPaused ? 'paused' : 'error',
    percent: pct,
    message: msg,
    exitCode: cp.exitCode == null ? null : cp.exitCode,
    error: wasPaused ? '' : (cp.error || msg),
    needsReboot: false,
    tempDir: cp.tempDir || '',
    resumeFrom: pct,
    timer: null,
    _finished: true,
    _fromCheckpoint: true
  };
}
function getCurrentInstallState() {
  if (cleanInstallState) return cleanInstallState;
  const cp = loadCleanInstallCheckpoint();
  const st = stateFromCheckpoint(cp);
  if (st) cleanInstallState = st;
  return cleanInstallState;
}
function cleanInstallPublic(state) {
  if (!state) return null;
  const installerOk = !!(state.installer && fs.existsSync(state.installer));
  return {
    id: state.id,
    status: state.status,
    stage: state.stage,
    percent: Math.max(0, Math.min(100, Math.round(state.percent || 0))),
    message: state.message || '',
    installerName: state.installerName || '',
    elapsedSec: Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)),
    exitCode: state.exitCode == null ? null : state.exitCode,
    error: state.error || '',
    needsReboot: !!state.needsReboot,
    logDir: state.tempDir || '',
    canResume: installerOk,
    paused: state.status === 'paused',
    resumeFrom: Math.max(0, Math.min(100, Math.round(state.resumeFrom || 0)))
  };
}
function sendCleanInstallProgress(state) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('driver:installProgress', cleanInstallPublic(state));
  }
}
function publishCleanInstall(state, status, stage, percent, message, extra) {
  if (cleanInstallState !== state) return;
  state.status = status;
  state.stage = stage;
  state.percent = percent;
  state.message = message;
  if (extra) Object.assign(state, extra);
  if (status === 'error' || status === 'paused') {
    state.resumeFrom = Math.max(0, Math.min(95, Math.round(state.percent || state.resumeFrom || 0)));
    saveCleanInstallCheckpoint(state);
  } else if (status === 'done' || status === 'cancelled') {
    clearCleanInstallCheckpoint();
  } else if (status === 'running') {
    const now = Date.now();
    if (!state._lastCheckpointAt || now - state._lastCheckpointAt > 1200) {
      state._lastCheckpointAt = now;
      saveCleanInstallCheckpoint(state);
    }
  }
  sendCleanInstallProgress(state);
}

function buildCleanInstallWrapper(opts) {
  const exe = String(opts.exe || '').replace(/'/g, "''");
  const pidFile = String(opts.pidFile || '').replace(/'/g, "''");
  const resultFile = String(opts.resultFile || '').replace(/'/g, "''");
  const logFile = String(opts.logFile || '').replace(/'/g, "''");
  return `$ErrorActionPreference = 'Stop'
$resultFile = '${resultFile}'
$pidFile = '${pidFile}'
$logFile = '${logFile}'
function Write-Log([string]$m) {
  try { Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {}
}
function Write-Result($obj) {
  try { ($obj | ConvertTo-Json -Compress) | Set-Content -LiteralPath $resultFile -Encoding UTF8 } catch {}
}
try {
  $exe = '${exe}'
  # NVIDIA 官方静默清洁安装参数：-s 静默、-clean 清理旧配置、-noreboot 不自动重启、-noeula 跳过协议、-nofinish 不弹完成页
  $installArgs = @('-s','-clean','-noreboot','-noeula','-nofinish')
  Write-Log ('launch: ' + $exe + ' ' + ($installArgs -join ' '))
  $p = Start-Process -FilePath $exe -ArgumentList $installArgs -PassThru -WindowStyle Hidden
  try { Set-Content -LiteralPath $pidFile -Value $p.Id -Encoding UTF8 } catch {}
  Write-Log ('installer pid: ' + $p.Id)
  $p.WaitForExit()
  $code = $p.ExitCode
  Write-Log ('installer exit: ' + $code)
  # 有些版本的安装包会先退出自身再由子进程 setup.exe 继续安装，等待 NVIDIA 子进程结束
  Start-Sleep -Milliseconds 900
  $deadline = (Get-Date).AddMinutes(20)
  while ((Get-Date) -lt $deadline) {
    $active = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
      try {
        $pn = $_.ProcessName.ToLowerInvariant()
        $path = $_.Path
        if (-not $path) { $false }
        elseif (($pn -match '^(setup|nvidiasetup|nvi2|nvinstall|7z|7za)$') -and ($path -match '(?i)\\\\NVIDIA\\\\|\\\\DisplayDriver\\\\|\\\\NVIDIA Corporation\\\\')) { $true }
        else { $false }
      } catch { $false }
    })
    if ($active.Count -eq 0) { break }
    Start-Sleep -Seconds 1
  }
  Write-Log 'installer process tree finished'
  Write-Result @{ ok = $true; exitCode = $code; finishedAt = (Get-Date).ToString('o') }
} catch {
  $msg = $_.Exception.Message
  Write-Log ('failed: ' + $msg)
  Write-Result @{ ok = $false; error = $msg; finishedAt = (Get-Date).ToString('o') }
}
`;
}

function beginCleanInstallJob(installer, opts) {
  const resumeFrom = opts && Number(opts.resumeFrom) ? Math.max(0, Math.min(95, Math.round(Number(opts.resumeFrom)))) : 0;
  clearCleanInstallCheckpoint();
  const id = 'ci-' + Date.now();
  const tmpDir = path.join(app.getPath('temp'), 'qingyue-clean-install', id);
  fs.mkdirSync(tmpDir, { recursive: true });
  const scriptPath = path.join(tmpDir, 'run-clean-install.ps1');
  const pidFile = path.join(tmpDir, 'installer.pid');
  const resultFile = path.join(tmpDir, 'result.json');
  const logFile = path.join(tmpDir, 'install.log');
  const wrapper = buildCleanInstallWrapper({ exe: installer, pidFile, resultFile, logFile });
  fs.writeFileSync(scriptPath, '\ufeff' + wrapper, 'utf8');
  try { fs.writeFileSync(logFile, '', 'utf8'); } catch (_) {}
  const state = {
    id,
    installer,
    installerName: path.basename(installer),
    startedAt: Date.now(),
    elevatedAt: 0,
    wrapperPid: null,
    status: 'running',
    stage: resumeFrom > 0 ? 'install' : 'prepare',
    percent: resumeFrom > 0 ? resumeFrom : 3,
    message: resumeFrom > 0
      ? `正在继续安装（从 ${resumeFrom}% 接着安装，复用已下载安装包，不会重新下载）…`
      : '正在准备清洁安装环境…',
    exitCode: null,
    error: '',
    tempDir: tmpDir,
    scriptPath,
    pidFile,
    resultFile,
    logFile,
    resumeFrom,
    timer: null,
    _lastCheckpointAt: 0,
    _finished: false
  };
  cleanInstallState = state;
  sendCleanInstallProgress(state);
  return state;
}

function finishCleanInstallFromResult(state) {
  if (state._finished) return;
  let result = null;
  try {
    const raw = fs.readFileSync(state.resultFile, 'utf8').replace(/^\uFEFF/, '').trim();
    if (raw) result = JSON.parse(raw);
  } catch (_) { return; } // 结果文件可能还在写入，下个轮询周期再读
  if (!result) return;
  state._finished = true;
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
  if (!result.ok) {
    const keepPct = Math.max(1, Math.min(99, Math.round(state.percent || 0)));
    const msg = `清洁安装未完成：${result.error || '安装脚本异常退出'}。已保留当前进度 ${keepPct}% 与本地安装包，点击「继续安装」将复用安装包继续安装，不会重新下载。`;
    publishCleanInstall(state, 'error', 'error', keepPct, msg, { error: msg, needsReboot: false, resumeFrom: keepPct });
    return;
  }
  const code = Number(result.exitCode);
  // NVIDIA 静默安装：0 = 成功；1 / 3010 / 1641 = 安装成功但需要重启后生效
  // 之前只把 0/3010/1641 当成功，导致返回 1 时误报安装失败。
  if (code === 0) {
    publishCleanInstall(state, 'done', 'done', 100,
      '清洁安装已完成，建议重启电脑后回到这里点击“重新检测”确认驱动版本。',
      { exitCode: code, error: '', needsReboot: false });
  } else if (code === 1 || code === 3010 || code === 1641) {
    publishCleanInstall(state, 'done', 'done', 100,
      `驱动已安装成功（退出码 ${code}，需要重启电脑后生效）。请立即重启电脑；重启后回到这里点击“重新检测”确认驱动版本。`,
      { exitCode: code, error: '', needsReboot: true });
  } else if (code === 1223) {
    publishCleanInstall(state, 'cancelled', 'cancelled', Math.min(state.percent || 0, 90),
      '安装已被取消（退出码 1223）。', { exitCode: code, error: '已取消安装' });
  } else {
    const keepPct = Math.max(1, Math.min(99, Math.round(state.percent || 0)));
    const hints = {
      2: '安装程序未找到兼容的显卡或系统（笔记本请确认下载的是 notebook 版驱动），也可能该版本已经安装。',
      3: '安装程序检测到硬件或系统不兼容，或当前环境不满足安装条件。',
      8: '驱动安装过程中失败，常见原因是旧驱动残留、安全软件拦截或系统组件缺失。',
      1602: '你取消了驱动安装。',
      1603: '安装过程中发生致命错误，常见于旧驱动残留、权限不足或磁盘空间不足。',
      1618: '另一个安装程序正在运行，请关闭其他安装/更新窗口后重试。',
      1619: '驱动安装包无法打开，可能下载不完整或已损坏，请重新下载。',
      1620: '驱动安装包已损坏，请重新下载。',
      1625: '安装被系统策略阻止。'
    };
    const hint = hints[code] || '安装程序没有正常完成，请先重启电脑；如果仍然失败，可使用“启动 DDU 彻底卸载”清理后再安装。';
    const msg = `清洁安装未完成（退出码 ${code}）：${hint} 已保留当前进度 ${keepPct}% 与本地安装包，无需重新下载；可点击「继续安装」直接接着安装，或点「暂停安装」先保留任务。`;
    publishCleanInstall(state, 'error', 'error', keepPct, msg,
      { exitCode: code, error: msg, needsReboot: false, resumeFrom: keepPct });
  }
}

function monitorCleanInstall(state) {
  const tick = () => {
    if (cleanInstallState !== state || state._finished) return;
    if (fs.existsSync(state.resultFile)) {
      finishCleanInstallFromResult(state);
      return;
    }
    const totalSec = (Date.now() - state.startedAt) / 1000;
    if (totalSec > 35 * 60) {
      state._finished = true;
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      const keepPct = Math.max(1, Math.min(99, Math.round(state.percent || 0)));
      publishCleanInstall(state, 'error', 'error', keepPct,
        `安装耗时超过 35 分钟，任务仍未返回（进度保留在 ${keepPct}%）。请检查桌面上是否有 NVIDIA 安装窗口需要处理，或点击「继续安装」/重启电脑后再试。`,
        { error: '安装超时', resumeFrom: keepPct });
      return;
    }
    const ready = state.elevatedAt ? (Date.now() - state.elevatedAt) / 1000 : 0;
    const resumeFrom = state.resumeFrom || 0;
    let stage, syncPercent, message;
    if (ready < 1.5) {
      stage = 'extract'; syncPercent = 12; message = '正在解压 NVIDIA 驱动安装包…';
    } else if (ready < 4) {
      stage = 'extract'; syncPercent = 12 + ((ready - 1.5) / 2.5) * 9; message = '正在解压 NVIDIA 驱动安装包…';
    } else if (ready < 32) {
      stage = 'clean'; syncPercent = 21 + Math.min(1, (ready - 4) / 28) * 21; message = '正在清理旧驱动配置与残留设置…';
    } else if (ready < 95) {
      stage = 'install'; syncPercent = 42 + Math.min(1, (ready - 32) / 63) * 38; message = '正在自动安装显卡驱动与组件，全程无需点击…';
    } else {
      stage = 'install'; syncPercent = 80 + Math.min(0.92, 1 - Math.exp(-(ready - 95) / 80)) * 10;
      message = '正在写入驱动文件并完成组件配置，请稍候…';
    }
    let percent = syncPercent;
    if (resumeFrom > 0) {
      // 继续安装时从上次保留的百分比接着走，进度不会再回到 0
      const norm = Math.max(0, Math.min(1, (syncPercent - 12) / 78));
      percent = resumeFrom + norm * (99 - resumeFrom);
      message = `正在继续安装（从 ${Math.round(resumeFrom)}% 接着安装，已复用本地安装包，不会重新下载）…` + message;
    }
    publishCleanInstall(state, 'running', stage, percent, message);
  };
  state.timer = setInterval(tick, 700);
  tick();
}

async function launchCleanInstallElevated(state) {
  const ps1Esc = state.scriptPath.replace(/'/g, "''");
  const ps = `
$ErrorActionPreference = 'Stop'
$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File','"${ps1Esc}"') -Verb RunAs -WindowStyle Hidden -PassThru
[PSCustomObject]@{ ok = $true; pid = $p.Id } | ConvertTo-Json -Compress
`;
  const res = await runPS(ps, 300000);
  const parsed = parseJsonOutput(res, null);
  if (!parsed || !parsed.ok) {
    const raw = ((res && (res.stderr || res.stdout)) || '').trim();
    const cancelled = /cancel|取消|拒绝|denied|1223/i.test(raw);
    return { ok: false, cancelled, error: cancelled ? '已取消管理员授权，未开始安装' : ('启动后台安装失败：' + (raw || '未知错误')) };
  }
  return { ok: true, pid: parsed.pid };
}

ipcMain.handle('driver:getInstallState', async () => {
  const st = getCurrentInstallState();
  return { ok: true, state: st ? cleanInstallPublic(st) : null };
});

ipcMain.handle('driver:cleanInstall', async (event, opts) => {
  if (cleanInstallState && cleanInstallState.status === 'running') {
    return { ok: false, error: '已有一个清洁安装任务正在后台进行，请等待完成。' };
  }
  let installer = opts && opts.path ? opts.path : newestDownloadedDriver();
  if (!installer || !fs.existsSync(installer)) {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择已下载的 NVIDIA 驱动安装程序',
      properties: ['openFile'],
      filters: [{ name: 'NVIDIA 安装程序', extensions: ['exe'] }]
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
    installer = result.filePaths[0];
  }
  if (!/\.exe$/i.test(installer) || !fs.existsSync(installer)) {
    return { ok: false, error: '请选择有效的 NVIDIA 驱动安装程序（.exe）' };
  }
  const info = parseJsonOutput(await runPS(`
$ErrorActionPreference='SilentlyContinue'
Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA|AMD|Intel' } | Select-Object name,driverVersion,driverDate | ConvertTo-Json -Compress
`), []);
  try {
    const backupDir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(backupDir, `driver-before-clean-${stamp}.json`), JSON.stringify({
      time: new Date().toISOString(), installer, previousDrivers: info
    }, null, 2), 'utf8');
  } catch (_) {}

  let state;
  try {
    state = beginCleanInstallJob(installer, null);
  } catch (e) {
    return { ok: false, error: '准备后台安装任务失败：' + ((e && e.message) || e) };
  }
  publishCleanInstall(state, 'running', 'elevate', 8, '等待管理员授权：请在弹出的 UAC 窗口点击“是”，授权后全程自动安装…');

  const launched = await launchCleanInstallElevated(state);
  if (cleanInstallState !== state) return { ok: false, error: '安装任务已失效，请重试' };
  if (!launched.ok) {
    state._finished = true;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    publishCleanInstall(state, launched.cancelled ? 'cancelled' : 'error', launched.cancelled ? 'cancelled' : 'error', 0,
      launched.error, { error: launched.cancelled ? '已取消安装' : launched.error });
    return { ok: false, cancelled: launched.cancelled, error: launched.error };
  }
  state.wrapperPid = launched.pid;
  state.elevatedAt = Date.now();
  publishCleanInstall(state, 'running', 'extract', 12, '已获得管理员权限，正在解压 NVIDIA 驱动安装包…');
  monitorCleanInstall(state);
  return { ok: true, started: true, id: state.id, path: installer };
});

// 安装失败/中断后暂停任务：保留本地安装包与进度检查点
ipcMain.handle('driver:pauseInstall', async () => {
  const st = getCurrentInstallState();
  if (!st) return { ok: false, error: '没有可暂停的安装任务' };
  if (st.status === 'running') return { ok: false, error: '安装任务正在运行中；如果安装失败或中断，可在这里暂停并保留进度。' };
  if (st.status === 'done' || st.status === 'cancelled') return { ok: false, error: '当前任务已结束，没有可暂停的任务。' };
  if (st.status === 'paused') return { ok: true, state: cleanInstallPublic(st) };
  if (!st.installer || !fs.existsSync(st.installer)) return { ok: false, error: '安装包已被移动或删除，无法保留任务，请重新下载安装包。' };
  st.status = 'paused';
  st.stage = 'paused';
  st.resumeFrom = Math.max(1, Math.min(95, Math.round(st.percent || st.resumeFrom || 1)));
  st.error = '';
  st.message = `安装已暂停在 ${Math.round(st.percent || st.resumeFrom)}%，安装包与进度已保留，点击「继续安装」直接接着安装，不会重新下载。`;
  saveCleanInstallCheckpoint(st);
  sendCleanInstallProgress(st);
  return { ok: true, state: cleanInstallPublic(st) };
});

// 继续安装：复用 Downloads 里的本地安装包重新拉起静默安装，不重新下载；进度从检查点接着显示
ipcMain.handle('driver:resumeInstall', async () => {
  const prev = getCurrentInstallState();
  if (!prev) return { ok: false, error: '没有可继续的安装任务' };
  if (prev.status === 'running') return { ok: false, error: '安装正在进行中，请等待完成或失败后再继续。' };
  if (prev.status === 'done' || prev.status === 'cancelled') return { ok: false, error: '当前任务已结束，无需继续。' };
  if (!prev.installer || !fs.existsSync(prev.installer)) {
    return { ok: false, error: '原安装包已被移动或删除，请重新下载或重新选择安装包。' };
  }
  const resumeFrom = Math.max(1, Math.min(95, Math.round(prev.resumeFrom || prev.percent || 1)));
  if (prev.timer) { clearInterval(prev.timer); prev.timer = null; }
  let state;
  try {
    state = beginCleanInstallJob(prev.installer, { resumeFrom });
  } catch (e) {
    return { ok: false, error: '准备继续安装任务失败：' + ((e && e.message) || e) };
  }
  publishCleanInstall(state, 'running', 'elevate', resumeFrom,
    `正在继续安装（从 ${resumeFrom}% 接着安装，已复用本地安装包，不会重新下载）…等待管理员授权：请在弹出的 UAC 窗口点击“是”。`);
  const launched = await launchCleanInstallElevated(state);
  if (cleanInstallState !== state) return { ok: false, error: '安装任务状态已变化，请稍后重试' };
  if (!launched.ok) {
    state._finished = true;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    if (launched.cancelled) {
      const msg = `已取消管理员授权，进度仍保留在 ${resumeFrom}%，可再次点击「继续安装」。`;
      publishCleanInstall(state, 'paused', 'paused', resumeFrom, msg, { error: '', resumeFrom });
      return { ok: false, cancelled: true, error: msg, state: cleanInstallPublic(state) };
    }
    const msg = launched.error || '继续安装失败';
    publishCleanInstall(state, 'error', 'error', resumeFrom,
      `${msg}。进度仍保留在 ${resumeFrom}%，可再次点击「继续安装」。`, { error: msg, resumeFrom });
    return { ok: false, error: msg, state: cleanInstallPublic(state) };
  }
  state.wrapperPid = launched.pid;
  state.elevatedAt = Date.now();
  publishCleanInstall(state, 'running', 'extract', Math.max(resumeFrom, 12), '已获得管理员权限，正在继续安装（复用本地安装包，不会重新下载）…');
  monitorCleanInstall(state);
  return { ok: true, started: true, id: state.id, path: state.installer, resumedFrom: resumeFrom };
});

// 放弃暂停/失败的任务：只清检查点，不删除已下载的安装包
ipcMain.handle('driver:discardInstall', async () => {
  const st = getCurrentInstallState();
  if (st && st.status === 'running') return { ok: false, error: '安装正在进行中，请等待完成后再操作。' };
  if (st && st.timer) { clearInterval(st.timer); st.timer = null; }
  cleanInstallState = null;
  clearCleanInstallCheckpoint();
  return { ok: true };
});

ipcMain.handle('tools:launchDdu', async () => {
  const exe = resourcePath('ddu', 'Display Driver Uninstaller.exe');
  if (!fs.existsSync(exe)) return { ok: false, error: '未找到 DDU' };
  const ps = `
$ErrorActionPreference='Stop'
Start-Process -FilePath '${exe.replace(/'/g, "''")}' -WorkingDirectory '${path.dirname(exe).replace(/'/g, "''")}' -Verb RunAs
'{"ok":true}'
`;
  const res = await runPS(ps, 30000);
  const parsed = parseJsonOutput(res, null);
  if (parsed && parsed.ok) return { ok: true };
  return { ok: false, error: (res.stderr || res.stdout || '启动 DDU 失败').trim() };
});

// ---------------------------------------------------------------------------
// NVIDIA Profile Inspector preset apply
// ---------------------------------------------------------------------------

const PRESET_FILES = {
  '20系': '20系.nip',
  '30系': '30系.nip',
  '40系': '40系.nip',
  '50系': '50系.nip',
  'K模型DLAA': 'K模型DLAA.nip'
};

ipcMain.handle('npi:applyPreset', async (event, presetKey) => {
  const fileName = PRESET_FILES[presetKey];
  if (!fileName) return { ok: false, error: '未知预设：' + presetKey };
  const src = resourcePath('presets', fileName);
  const npiDir = resourcePath('npi');
  const npiExe = path.join(npiDir, 'nvidiaProfileInspector.exe');
  if (!fs.existsSync(src) || !fs.existsSync(npiExe)) return { ok: false, error: '预设或 Profile Inspector 文件缺失' };
  const tmpDir = path.join(os.tmpdir(), 'framex-npi');
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpNip = path.join(tmpDir, 'delta_' + Date.now() + '.nip');
  fs.copyFileSync(src, tmpNip);
  const outFile = path.join(tmpDir, 'result.json');
  try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch (_) {}
  const ps1Path = path.join(tmpDir, 'apply.ps1');
  const ps1 = `$ErrorActionPreference='Stop'
try {
  $p = Start-Process -FilePath '${npiExe.replace(/'/g, "''")}' -ArgumentList @('-silentImport', '"${tmpNip.replace(/'/g, "''")}"', '-silent') -WorkingDirectory '${npiDir.replace(/'/g, "''")}' -Verb RunAs -Wait -PassThru
  $r = @{ ok = ($p.ExitCode -eq 0); exitCode = $p.ExitCode; message = '已导入 Delta Force 预设' }
} catch {
  $r = @{ ok = $false; error = $_.Exception.Message }
}
$r | ConvertTo-Json -Compress | Out-File -FilePath '${outFile.replace(/'/g, "''")}' -Encoding utf8
`;
  fs.writeFileSync(ps1Path, '\ufeff' + ps1, 'utf8');
  const ps = `
$ErrorActionPreference='Stop'
try {
  $p = Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','"${ps1Path.replace(/'/g, "''")}"') -Verb RunAs -Wait -PassThru -WindowStyle Hidden
  '{"ok":true}'
} catch {
  [PSCustomObject]@{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress
}
`;
  const res = await runPS(ps, 90000);
  if (fs.existsSync(outFile)) {
    const text = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
    const parsed = parseJsonOutput({ stdout: text }, null);
    if (parsed) return parsed;
  }
  const errText = (res.stderr || res.stdout || '').trim();
  if (/cancel/i.test(errText)) return { ok: false, error: '已取消 UAC 提权' };
  return { ok: false, error: '应用失败：' + errText };
});

ipcMain.handle('npi:importCustom', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择 NVIDIA Profile Inspector 预设 (.nip)',
    properties: ['openFile'],
    filters: [{ name: 'NVIDIA 预设文件', extensions: ['nip'] }]
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  const tmpNip = result.filePaths[0];
  const npiDir = resourcePath('npi');
  const npiExe = path.join(npiDir, 'nvidiaProfileInspector.exe');
  const outFile = path.join(os.tmpdir(), 'framex-npi-custom-result.json');
  try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch (_) {}
  const ps = `
try {
  Start-Process -FilePath '${npiExe.replace(/'/g, "''")}' -ArgumentList @('-silentImport', '"${tmpNip.replace(/'/g, "''")}"') -WorkingDirectory '${npiDir.replace(/'/g, "''")}' -Verb RunAs -Wait
  '{"ok":true,"message":"自定义预设已导入"}'
} catch {
  [PSCustomObject]@{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress
}
`;
  const res = await runPS(ps, 90000);
  const parsed = parseJsonOutput(res, null);
  if (parsed) return parsed;
  return { ok: false, error: (res.stderr || res.stdout || '导入失败').trim() };
});

// ---------------------------------------------------------------------------
// Display gamma filter + custom filter presets
// ---------------------------------------------------------------------------

const FILTER_SHARE_PREFIX = 'QINGYUE-PRESET-V1:';
const LEGACY_FILTER_SHARE_PREFIX = 'FRAMEX-PRESET-V1:';
const FILTER_PARAM_RANGES = {
  brightness: [35, 65, 50], contrast: [35, 65, 50], gamma: [35, 65, 50],
  saturation: [0, 100, 55], sharpness: [0, 100, 40], temperature: [4500, 8500, 6500]
};

function clampNum(v, min, max, def) {
  const n = Number(v);
  if (!isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeFilterParams(p) {
  const out = {};
  for (const [k, r] of Object.entries(FILTER_PARAM_RANGES)) out[k] = clampNum(p ? p[k] : undefined, r[0], r[1], r[2]);
  return out;
}

function sanitizeCurves(curves) {
  if (!curves || typeof curves !== 'object') return null;
  const out = {};
  for (const ch of ['r', 'g', 'b']) {
    const arr = curves[ch];
    if (!Array.isArray(arr) || arr.length !== 256) return null;
    const vals = arr.map(v => clampNum(v, 0, 65535, 0));
    for (let i = 1; i < 256; i++) if (vals[i] < vals[i - 1]) return null;
    out[ch] = vals;
  }
  return out;
}

function fitFilterParams(curves) {
  const tr = curves.r.map(v => v / 65535), tg = curves.g.map(v => v / 65535), tb = curves.b.map(v => v / 65535);
  function err(b, c, g, k) {
    const br = b / 50, co = c / 50, ge = 0.5 + g / 100;
    let rm = 1, gm = 1, bm = 1;
    if (k > 6500) rm = 1 + (k - 6500) / 6500 * 0.14;
    else if (k < 6500) bm = 1 - (6500 - k) / 6500 * 0.16;
    const norm = Math.max(rm, gm, bm); rm /= norm; gm /= norm; bm /= norm;
    let e = 0;
    for (let i = 0; i < 256; i += 8) {
      let v = Math.pow(i / 255, 1 / ge);
      v = (v - 0.5) * co + 0.5; v *= br;
      const vr = Math.min(1, Math.max(0, v * rm)), vg = Math.min(1, Math.max(0, v * gm)), vb = Math.min(1, Math.max(0, v * bm));
      e += (vr - tr[i]) ** 2 + (vg - tg[i]) ** 2 + (vb - tb[i]) ** 2;
    }
    return e;
  }
  let best = { e: Infinity, b: 50, c: 50, g: 50, k: 6500 };
  for (let b = 40; b <= 60; b += 2) for (let c = 36; c <= 62; c += 3) for (let g = 44; g <= 65; g += 3) for (let k = 5500; k <= 8000; k += 350) {
    const e = err(b, c, g, k); if (e < best.e) best = { e, b, c, g, k };
  }
  for (let b = best.b - 2; b <= best.b + 2; b++) for (let c = best.c - 3; c <= best.c + 3; c++) for (let g = best.g - 2; g <= best.g + 2; g++) for (let k = best.k - 350; k <= best.k + 350; k += 100) {
    if (b < 35 || b > 65 || c < 35 || c > 65 || g < 35 || g > 65 || k < 4500 || k > 8500) continue;
    const e = err(b, c, g, k); if (e < best.e) best = { e, b, c, g, k };
  }
  return { brightness: best.b, contrast: best.c, gamma: best.g, saturation: 55, sharpness: 38, temperature: Math.max(5500, best.k) };
}

function readIccCurves(filePath) {
  const data = fs.readFileSync(filePath);
  if (data.length < 132 || data.toString('latin1', 36, 40) !== 'acsp') throw new Error('不是有效的 ICC / ICM 色彩配置文件');
  const count = data.readUInt32BE(128);
  const tags = {};
  for (let i = 0; i < count; i++) {
    const off = 132 + i * 12;
    if (off + 12 > data.length) break;
    const sig = data.toString('latin1', off, off + 4);
    tags[sig] = { offset: data.readUInt32BE(off + 4), size: data.readUInt32BE(off + 8) };
  }
  function readCurve(tag) {
    const t = tags[tag];
    if (!t || t.offset + 12 > data.length) return null;
    if (data.toString('latin1', t.offset, t.offset + 4) !== 'curv') return null;
    const n = data.readUInt32BE(t.offset + 8);
    if (n === 0) {
      const arr = []; for (let i = 0; i < 256; i++) arr.push(Math.round((i / 255) * 65535)); return arr;
    }
    if (n === 1) {
      const gamma = data.readUInt16BE(t.offset + 12) / 256;
      const arr = []; for (let i = 0; i < 256; i++) arr.push(Math.round(Math.pow(i / 255, gamma) * 65535)); return arr;
    }
    if (t.offset + 12 + n * 2 > data.length) return null;
    const arr = [];
    for (let i = 0; i < 256; i++) {
      const idx = n === 256 ? i : Math.round(i * (n - 1) / 255);
      arr.push(data.readUInt16BE(t.offset + 12 + idx * 2));
    }
    return arr;
  }
  const curves = { r: readCurve('rTRC'), g: readCurve('gTRC'), b: readCurve('bTRC') };
  if (!curves.r || !curves.g || !curves.b) {
    // 退化到 vcgt 表（部分 LUT 型 ICC 只有 vcgt）
    const v = tags['vcgt'];
    if (!v || v.offset + 12 > data.length || data.toString('latin1', v.offset, v.offset + 4) !== 'vcgt') {
      throw new Error('该 ICC 文件中没有可用的 RGB 曲线（需要 rTRC/gTRC/bTRC 或 vcgt）');
    }
    const type = data.readUInt32BE(v.offset + 8);
    if (type === 0 && v.size >= 1548) {
      const start = v.size >= 1554 ? 18 : 12;
      for (const [ch, base] of [['r', start], ['g', start + 512], ['b', start + 1024]]) {
        const arr = []; for (let i = 0; i < 256; i++) arr.push(data.readUInt16BE(v.offset + base + i * 2));
        curves[ch] = arr;
      }
    } else {
      throw new Error('暂不支持该类型的 vcgt 表（仅支持 256 点表）');
    }
  }
  const clean = sanitizeCurves(curves);
  if (!clean) throw new Error('ICC 曲线不是单调递增的 256 点表，无法安全写入显卡 LUT');
  return clean;
}

function parseFilterShareText(raw) {
  let text = String(raw == null ? '' : raw).trim();
  if (!text) throw new Error('内容为空');
  let obj = null;
  if (text.startsWith(FILTER_SHARE_PREFIX) || text.startsWith(LEGACY_FILTER_SHARE_PREFIX)) {
    const prefix = text.startsWith(FILTER_SHARE_PREFIX) ? FILTER_SHARE_PREFIX : LEGACY_FILTER_SHARE_PREFIX;
    const b64 = text.slice(prefix.length).replace(/\s+/g, '');
    try { obj = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')); } catch (e) { throw new Error('分享码损坏，无法解析'); }
  } else {
    try { obj = JSON.parse(text); } catch (e) {
      try { obj = JSON.parse(Buffer.from(text, 'base64').toString('utf8')); } catch (e2) { throw new Error('无法识别预设内容：请粘贴完整的 QINGYUE-PRESET-V1 分享码或 JSON 预设'); }
    }
  }
  if (obj && obj.preset && !obj.params && !obj.curves) obj = obj.preset;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('预设格式无效');
  let curves = null;
  if (obj.curves) {
    curves = sanitizeCurves(obj.curves);
    if (!curves) throw new Error('预设中的 ICC 曲线无效（需为 R/G/B 各 256 点且单调不减）');
  }
  const params = sanitizeFilterParams(obj.params || (curves ? fitFilterParams(curves) : {}));
  const name = String(obj.name || '导入的滤镜预设').trim().slice(0, 24) || '导入的滤镜预设';
  const sub = String(obj.sub || (curves ? 'ICC 曲线 · 导入' : '参数预设 · 导入')).trim().slice(0, 24);
  const desc = String(obj.desc || '由他人分享的滤镜预设').trim().slice(0, 120);
  return { name, sub, desc, tag: '导入', source: curves ? 'icc' : 'param', params, curves: curves || undefined };
}

function filterPresetStorePath() {
  const file = path.join(app.getPath('userData'), 'filter-presets.json');
  // 从旧版 FrameX 迁移自定义预设，改名后老用户数据不丢
  if (!fs.existsSync(file)) {
    try {
      const legacy = path.join(app.getPath('appData'), 'FrameX', 'filter-presets.json');
      if (fs.existsSync(legacy)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.copyFileSync(legacy, file); }
    } catch (_) {}
  }
  return file;
}

function loadCustomFilterPresets() {
  try {
    const raw = JSON.parse(fs.readFileSync(filterPresetStorePath(), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter(p => p && typeof p.id === 'string' && /^u-[a-z0-9]+$/i.test(p.id)).map(p => {
      const curves = p.curves ? sanitizeCurves(p.curves) : null;
      return {
        id: p.id, name: String(p.name || '自定义预设').slice(0, 24), sub: String(p.sub || '我的预设').slice(0, 24),
        desc: String(p.desc || '').slice(0, 120), tag: '我的', source: curves ? 'icc' : 'param',
        params: sanitizeFilterParams(p.params), curves: curves || undefined, createdAt: p.createdAt || Date.now()
      };
    });
  } catch (e) { return []; }
}

function saveCustomFilterPresets(list) {
  const file = filterPresetStorePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
}

function readBuiltinFilterPresets() {
  const dir = resourcePath('filters');
  const out = [];
  try {
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.toLowerCase().endsWith('.json')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const curves = raw.curves ? sanitizeCurves(raw.curves) : null;
        out.push({
          id: raw.id || path.basename(f, '.json'), builtin: true,
          name: String(raw.name || '内置滤镜').slice(0, 24), sub: String(raw.sub || '内置预设').slice(0, 24),
          tag: String(raw.tag || '内置').slice(0, 12), desc: String(raw.desc || '').slice(0, 120),
          source: curves ? 'icc' : 'param', params: sanitizeFilterParams(raw.params),
          curves: curves || undefined, origin: raw.origin || ''
        });
      } catch (_) {}
    }
  } catch (_) {}
  return out;
}

ipcMain.handle('filter:getPresets', async () => ({
  ok: true, builtin: readBuiltinFilterPresets(), custom: loadCustomFilterPresets()
}));

ipcMain.handle('filter:savePreset', async (event, input) => {
  try {
    if (!input || typeof input !== 'object') return { ok: false, error: '预设数据无效' };
    const name = String(input.name || '').trim().slice(0, 24);
    if (!name) return { ok: false, error: '请填写预设名称' };
    const curves = input.curves ? sanitizeCurves(input.curves) : null;
    if (input.curves && !curves) return { ok: false, error: 'ICC 曲线无效（需为 256 点单调曲线）' };
    const list = loadCustomFilterPresets();
    let id = typeof input.id === 'string' && /^u-[a-z0-9]+$/i.test(input.id) ? input.id : '';
    if (!id) id = 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const item = {
      id, name, sub: String(input.sub || (curves ? 'ICC 曲线 · 我的预设' : '参数预设 · 我的预设')).slice(0, 24),
      desc: String(input.desc || '').trim().slice(0, 120), tag: String(input.tag || '我的').slice(0, 8),
      source: curves ? 'icc' : 'param', params: sanitizeFilterParams(input.params),
      curves: curves || undefined, createdAt: Date.now()
    };
    const idx = list.findIndex(p => p.id === id);
    if (idx >= 0) list[idx] = item; else list.push(item);
    saveCustomFilterPresets(list);
    return { ok: true, preset: item, custom: list };
  } catch (e) { return { ok: false, error: '保存失败：' + (e.message || e) }; }
});

ipcMain.handle('filter:deletePreset', async (event, id) => {
  if (typeof id !== 'string' || !/^u-[a-z0-9]+$/i.test(id)) return { ok: false, error: '只能删除自定义预设' };
  const list = loadCustomFilterPresets().filter(p => p.id !== id);
  saveCustomFilterPresets(list);
  return { ok: true, custom: list };
});

ipcMain.handle('filter:importPresetText', async (event, text) => {
  try { return { ok: true, draft: parseFilterShareText(text) }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('filter:importPresetFile', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择要导入的滤镜预设（.json / .txt / .icc / .icm）',
    properties: ['openFile'],
    filters: [
      { name: '滤镜预设或 ICC 配置文件', extensions: ['json', 'txt', 'icc', 'icm', 'framex'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true };
  const file = result.filePaths[0];
  try {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.icc' || ext === '.icm') {
      const curves = readIccCurves(file);
      const params = fitFilterParams(curves);
      const base = path.basename(file, path.extname(file)).slice(0, 24);
      return { ok: true, draft: { name: base || 'ICC 滤镜预设', sub: 'ICC 曲线 · 导入', desc: '从 ICC 色彩配置文件解析的 256 点精确曲线预设', tag: '导入', source: 'icc', params, curves } };
    }
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const draft = parseFilterShareText(text);
    if (draft.name === '导入的滤镜预设') draft.name = path.basename(file, path.extname(file)).slice(0, 24) || draft.name;
    return { ok: true, draft };
  } catch (e) {
    return { ok: false, error: '导入失败：' + (e.message || e) };
  }
});

ipcMain.handle('filter:apply', async (event, payload) => {
  const exe = resourcePath('tools', 'GammaTool.exe');
  if (!fs.existsSync(exe)) return { ok: false, error: 'GammaTool 缺失' };
  if (payload && payload.curves) {
    const curves = sanitizeCurves(payload.curves);
    if (!curves) return { ok: false, error: '滤镜曲线无效，无法应用' };
    const tmp = path.join(os.tmpdir(), 'framex-lut-' + Date.now() + '.txt');
    try {
      fs.writeFileSync(tmp, [curves.r, curves.g, curves.b].map(a => a.join(' ')).join('\n'), 'utf8');
    } catch (e) { return { ok: false, error: '写入曲线文件失败' }; }
    return new Promise((resolve) => {
      execFile(exe, ['applycurves', tmp], { encoding: 'utf8', windowsHide: true }, (err, stdout) => {
        try { fs.unlinkSync(tmp); } catch (_) {}
        if (err) return resolve({ ok: false, error: '应用 ICC 曲线失败（可能显卡驱动不支持 Gamma Ramp）' });
        resolve({ ok: true, message: 'ICC 精确曲线已应用到屏幕', raw: stdout.trim() });
      });
    });
  }
  const params = payload || {};
  const b = Math.round(Number(params.brightness) || 50);
  const c = Math.round(Number(params.contrast) || 50);
  const g = Math.round(Number(params.gamma) || 50);
  const k = Math.round(Number(params.temperature) || 6500);
  return new Promise((resolve) => {
    execFile(exe, ['apply', String(b), String(c), String(g), String(k)], { encoding: 'utf8', windowsHide: true }, (err, stdout) => {
      if (err) return resolve({ ok: false, error: '应用失败（可能显卡驱动不支持 Gamma Ramp）' });
      resolve({ ok: true, message: '滤镜已应用到屏幕', raw: stdout.trim() });
    });
  });
});

ipcMain.handle('filter:reset', async () => {
  const exe = resourcePath('tools', 'GammaTool.exe');
  return new Promise((resolve) => {
    execFile(exe, ['reset'], { encoding: 'utf8', windowsHide: true }, (err) => {
      if (err) return resolve({ ok: false, error: '还原失败' });
      resolve({ ok: true, message: '屏幕色彩已还原为默认' });
    });
  });
});

// ---------------------------------------------------------------------------
// System optimization
// ---------------------------------------------------------------------------

const OPT_DEFS = {
  gamemode: { label: 'Windows 游戏模式', scope: 'system' },
  gamebar_dvr: { label: '关闭 Game Bar 与后台录制', scope: 'system' },
  hags: { label: '硬件加速 GPU 计划 (HAGS)', scope: 'system' },
  power_plan: { label: '高性能 / 卓越性能电源计划', scope: 'system' },
  mouse_accel: { label: '关闭鼠标加速', scope: 'system' },
  network_throttle: { label: '解除网络限速与多媒体节流', scope: 'system' },
  xbox_services: { label: '禁用 Xbox 后台服务', scope: 'service' },
  sysmain: { label: '关闭 SysMain 预读取服务', scope: 'service' },
  wsearch: { label: '关闭 Windows 搜索索引', scope: 'service' },
  game_priority: { label: '三角洲行动进程高优先级', scope: 'game' },
  transparency: { label: '关闭系统透明与动画特效', scope: 'system' },
  temp_clean: { label: '清理系统临时文件（跳过着色器缓存）', scope: 'clean' }
};

const CPU_OPT_DEFS = {
  cpu_boost: { label: '处理器性能提升模式（激进）', scope: 'cpu' },
  cpu_parking: { label: '关闭核心停泊', scope: 'cpu' },
  cpu_priority: { label: '前台程序优先调度', scope: 'cpu' },
  cpu_throttle: { label: '关闭 Windows 电源节流', scope: 'cpu' },
  cpu_pcie: { label: '关闭 PCIe 链接状态电源管理', scope: 'board' },
  cpu_usb: { label: '关闭 USB 选择性暂停', scope: 'board' }
};

// ---------------------------------------------------------------------------
// 系统精简（思路参考 MqtOS：清理后台服务 / 遥测 / 计划任务，可一键还原）
// ---------------------------------------------------------------------------
const SLIM_SERVICES = [
  'DiagTrack',          // 连接用户体验与遥测
  'dmwappushservice',   // WAP 推送消息路由（遥测）
  'WerSvc',             // Windows 错误报告
  'MapsBroker',         // 离线地图管理器
  'RemoteRegistry',     // 远程注册表
  'Fax',                // 传真
  'RetailDemo',         // 零售演示模式
  'Ndu'                 // Windows 网络数据使用监控（常见内存占用来源）
];

const SLIM_TASKS = [
  { path: '\\Microsoft\\Windows\\Application Experience\\', name: 'ProgramDataUpdater' },
  { path: '\\Microsoft\\Windows\\Application Experience\\', name: 'Microsoft Compatibility Appraiser' },
  { path: '\\Microsoft\\Windows\\Customer Experience Improvement Program\\', name: 'Consolidator' },
  { path: '\\Microsoft\\Windows\\Customer Experience Improvement Program\\', name: 'UsbCeip' },
  { path: '\\Microsoft\\Windows\\Autochk\\', name: 'Proxy' },
  { path: '\\Microsoft\\Windows\\Feedback\\Siuf\\', name: 'DmClient' },
  { path: '\\Microsoft\\Windows\\Feedback\\Siuf\\', name: 'DmClientOnScenarioDownload' },
  { path: '\\Microsoft\\Windows\\Windows Error Reporting\\', name: 'QueueReporting' },
  { path: '\\Microsoft\\Windows\\DiskDiagnostic\\', name: 'Microsoft-Windows-DiskDiagnosticDataCollector' }
];

const SLIM_REGS = [
  { path: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', name: 'AllowTelemetry', value: 0 },
  { path: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection', name: 'AllowTelemetry', value: 0 },
  { path: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\CloudContent', name: 'DisableWindowsConsumerFeatures', value: 1 },
  { path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', name: 'GlobalUserDisabled', value: 1 },
  { path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SilentInstalledAppsEnabled', value: 0 },
  { path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SystemPaneSuggestionsEnabled', value: 0 },
  { path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\UserProfileEngagement', name: 'ScoobeSystemSettingEnabled', value: 0 }
];

function psQuote(s) {
  return "'" + String(s == null ? '' : s).replace(/'/g, "''") + "'";
}

function buildSlimScript(mode, backupPath, outFile) {
  const svcList = SLIM_SERVICES.map(n => psQuote(n)).join(',');
  const taskDefs = SLIM_TASKS.map(t => `@{ path=${psQuote(t.path)}; name=${psQuote(t.name)} }`).join(',');
  const regDefs = SLIM_REGS.map(r => `@{ path=${psQuote(r.path)}; name=${psQuote(r.name)}; value=${Number(r.value)} }`).join(',');
  const outQ = psQuote(outFile);
  const backupQ = psQuote(backupPath);
  if (mode === 'restore') {
    return String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$log = New-Object System.Collections.ArrayList
function AddLog([string]$s) { [void]$log.Add($s) }
$backupPath = ${backupQ}
try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) { throw '需要管理员权限才能还原系统精简' }
  if (-not (Test-Path -LiteralPath $backupPath)) { throw '未找到系统精简备份（可能尚未执行过一键精简）' }
  $backup = Get-Content -LiteralPath $backupPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $svcCount = 0
  foreach ($svc in @($backup.services)) {
    if (-not $svc -or -not $svc.name) { continue }
    $name = [string]$svc.name
    if (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) { continue }
    $start = [int]$svc.start
    $delayed = [int]$svc.delayed
    if ($start -eq 2) {
      if ($delayed -eq 1) { sc.exe config $name start= delayed-auto | Out-Null }
      else { sc.exe config $name start= auto | Out-Null }
    } elseif ($start -eq 3) {
      sc.exe config $name start= demand | Out-Null
    } elseif ($start -eq 4) {
      sc.exe config $name start= disabled | Out-Null
    }
    if ($svc.wasRunning -and $start -ne 4) { Start-Service -Name $name -ErrorAction SilentlyContinue }
    $svcCount++
  }
  AddLog ('已还原 ' + $svcCount + ' 个后台服务的原始启动方式')
  $taskCount = 0
  foreach ($t in @($backup.tasks)) {
    if (-not $t -or -not $t.name) { continue }
    if ($t.enabled) {
      Enable-ScheduledTask -TaskPath ([string]$t.path) -TaskName ([string]$t.name) -ErrorAction SilentlyContinue | Out-Null
    }
    $taskCount++
  }
  AddLog ('已恢复 ' + $taskCount + ' 个计划任务')
  $regCount = 0
  foreach ($r in @($backup.regs)) {
    if (-not $r -or -not $r.name) { continue }
    $path = [string]$r.path
    $name = [string]$r.name
    if ($r.exists) {
      if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
      if ($null -ne $r.value) {
        New-ItemProperty -Path $path -Name $name -Value ([int]$r.value) -PropertyType DWord -Force | Out-Null
      }
    } else {
      Remove-ItemProperty -Path $path -Name $name -ErrorAction SilentlyContinue
    }
    $regCount++
  }
  AddLog ('已还原 ' + $regCount + ' 项遥测与后台策略')
  Remove-Item -LiteralPath $backupPath -Force -ErrorAction SilentlyContinue
  $res = @{ ok = $true; log = $log }
} catch {
  $res = @{ ok = $false; error = $_.Exception.Message; log = $log }
}
$res | ConvertTo-Json -Depth 4 -Compress | Out-File -FilePath ${outQ} -Encoding utf8
`;
  }
  return String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$log = New-Object System.Collections.ArrayList
function AddLog([string]$s) { [void]$log.Add($s) }
function RegDword([string]$path, [string]$name, $value) {
  if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
  New-ItemProperty -Path $path -Name $name -Value $value -PropertyType DWord -Force | Out-Null
}
function RegGet([string]$path, [string]$name) {
  try {
    $v = (Get-ItemProperty -Path $path -Name $name -ErrorAction Stop).$name
    return @{ exists = $true; value = $v }
  } catch {
    return @{ exists = $false; value = $null }
  }
}
$svcNames = @(${svcList})
$taskDefs = @(${taskDefs})
$regDefs = @(${regDefs})
$backupPath = ${backupQ}
try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) { throw '需要管理员权限才能精简系统' }
  $backup = $null
  if (Test-Path -LiteralPath $backupPath) {
    try { $backup = Get-Content -LiteralPath $backupPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $backup = $null }
  }
  if (-not $backup -or -not $backup.services) {
    $svcBackup = @()
    foreach ($n in $svcNames) {
      $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\' + $n
      $startInfo = RegGet $key 'Start'
      if (-not $startInfo.exists) { continue }
      $delayedInfo = RegGet $key 'DelayedAutostart'
      $s = Get-Service -Name $n -ErrorAction SilentlyContinue
      $svcBackup += @{
        name = $n
        start = [int]$startInfo.value
        delayed = if ($delayedInfo.exists) { [int]$delayedInfo.value } else { 0 }
        wasRunning = [bool]($s -and $s.Status -eq 'Running')
      }
    }
    $taskBackup = @()
    foreach ($t in $taskDefs) {
      $task = Get-ScheduledTask -TaskPath $t.path -TaskName $t.name -ErrorAction SilentlyContinue
      if ($task) {
        $taskBackup += @{ path = $t.path; name = $t.name; enabled = ([string]$task.State -ne 'Disabled') }
      }
    }
    $regBackup = @()
    foreach ($r in $regDefs) {
      $got = RegGet $r.path $r.name
      $regBackup += @{ path = $r.path; name = $r.name; exists = [bool]$got.exists; value = $got.value }
    }
    $backup = @{ createdAt = (Get-Date).ToString('s'); services = $svcBackup; tasks = $taskBackup; regs = $regBackup }
    $backupDir = Split-Path -Parent $backupPath
    if ($backupDir -and -not (Test-Path -LiteralPath $backupDir)) { New-Item -ItemType Directory -Path $backupDir -Force | Out-Null }
    $backup | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupPath -Encoding UTF8
    AddLog '已备份精简前的服务、计划任务与注册表状态，可随时一键还原'
  }

  $svcDone = 0
  foreach ($n in $svcNames) {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    if (-not $s) { continue }
    Stop-Service -Name $n -Force -ErrorAction SilentlyContinue
    Set-Service -Name $n -StartupType Disabled -ErrorAction SilentlyContinue
    $svcDone++
  }
  AddLog ('已关闭 ' + $svcDone + ' 个非必要后台服务（遥测 / 错误报告 / 地图 / 传真 / 远程注册表 / Ndu）')

  $taskDone = 0
  foreach ($t in $taskDefs) {
    $task = Get-ScheduledTask -TaskPath $t.path -TaskName $t.name -ErrorAction SilentlyContinue
    if ($task) {
      Disable-ScheduledTask -TaskPath $t.path -TaskName $t.name -ErrorAction SilentlyContinue | Out-Null
      $taskDone++
    }
  }
  AddLog ('已停用 ' + $taskDone + ' 个遥测与后台维护计划任务')

  foreach ($r in $regDefs) { RegDword $r.path $r.name $r.value }
  AddLog '已关闭系统遥测、后台应用与开始菜单推广推荐'
  AddLog '未改动 Defender、Windows Update、音频、蓝牙、打印与网络驱动，可随时点“还原精简”恢复'
  $res = @{ ok = $true; log = $log }
} catch {
  $res = @{ ok = $false; error = $_.Exception.Message; log = $log }
}
$res | ConvertTo-Json -Depth 4 -Compress | Out-File -FilePath ${outQ} -Encoding utf8
`;
}

function buildOptimizeScript(selection) {
  // selection: [{id, enabled}]
  return `
$ErrorActionPreference = 'SilentlyContinue'
$log = New-Object System.Collections.ArrayList
function AddLog([string]$s) { [void]$log.Add($s) }
function SetDword([string]$path, [string]$name, $value) {
  if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
  New-ItemProperty -Path $path -Name $name -Value $value -PropertyType DWord -Force | Out-Null
}
function IsEnabled($id) {
  return (@($selection | Where-Object { $_.id -eq $id -and $_.enabled })).Count -gt 0
}
try {
  if (IsEnabled 'gamemode') {
    $p='HKCU:\\Software\\Microsoft\\GameBar'
    SetDword $p 'GameModeEnabled' 1
    SetDword $p 'AllowAutoGameMode' 1
    SetDword $p 'AutoGameModeEnabled' 1
    AddLog '已开启 Windows 游戏模式'
  } else {
    SetDword 'HKCU:\\Software\\Microsoft\\GameBar' 'GameModeEnabled' 0
    AddLog '已关闭 Windows 游戏模式'
  }
  if (IsEnabled 'gamebar_dvr') {
    SetDword 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' 'AppCaptureEnabled' 0
    SetDword 'HKCU:\\System\\GameConfigStore' 'GameDVR_Enabled' 0
    SetDword 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR' 'AllowGameDVR' 0
    AddLog '已关闭 Game Bar 后台录制 / Game DVR'
  } else {
    SetDword 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' 'AppCaptureEnabled' 1
    SetDword 'HKCU:\\System\\GameConfigStore' 'GameDVR_Enabled' 1
    AddLog '已恢复 Game DVR 默认'
  }
  if (IsEnabled 'hags') {
    SetDword 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' 'HwSchMode' 2
    AddLog '已开启硬件加速 GPU 计划（重启后生效）'
  } else {
    SetDword 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' 'HwSchMode' 1
    AddLog '已关闭硬件加速 GPU 计划（重启后生效）'
  }
  if (IsEnabled 'power_plan') {
    $ultimate = 'e9a42b02-d5df-448d-aa00-03f14749eb61'
    $out = powercfg -duplicatescheme $ultimate 2>&1 | Out-String
    $m = [regex]::Match($out, '([0-9a-fA-F-]{36})')
    if ($m.Success) {
      powercfg -setactive $m.Groups[1].Value | Out-Null
      AddLog '已启用“卓越性能”电源计划'
    } else {
      powercfg -setactive '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c' | Out-Null
      AddLog '已启用“高性能”电源计划'
    }
  } else {
    powercfg -setactive '381b4222-f694-41f0-9685-ff5bb260df2e' | Out-Null
    AddLog '已恢复“平衡”电源计划'
  }
  if (IsEnabled 'mouse_accel') {
    $p='HKCU:\\Control Panel\\Mouse'
    Set-ItemProperty -Path $p -Name 'MouseSpeed' -Value '0'
    Set-ItemProperty -Path $p -Name 'MouseThreshold1' -Value '0'
    Set-ItemProperty -Path $p -Name 'MouseThreshold2' -Value '0'
    AddLog '已关闭鼠标加速（指针 1:1）'
  } else {
    $p='HKCU:\\Control Panel\\Mouse'
    Set-ItemProperty -Path $p -Name 'MouseSpeed' -Value '1'
    Set-ItemProperty -Path $p -Name 'MouseThreshold1' -Value '6'
    Set-ItemProperty -Path $p -Name 'MouseThreshold2' -Value '10'
    AddLog '已恢复鼠标加速默认'
  }
  if (IsEnabled 'network_throttle') {
    $p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile'
    SetDword $p 'NetworkThrottlingIndex' -1
    SetDword $p 'SystemResponsiveness' 0
    $g=$p + '\\Tasks\\Games'
    SetDword $g 'GPU Priority' 8
    SetDword $g 'Priority' 6
    Set-ItemProperty -Path $g -Name 'Scheduling Category' -Value 'High'
    Set-ItemProperty -Path $g -Name 'SFIO Priority' -Value 'High'
    AddLog '已解除网络限速并提升游戏多媒体调度优先级'
  } else {
    $p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile'
    SetDword $p 'NetworkThrottlingIndex' 10
    SetDword $p 'SystemResponsiveness' 20
    $g=$p + '\\Tasks\\Games'
    SetDword $g 'GPU Priority' 8
    SetDword $g 'Priority' 2
    Set-ItemProperty -Path $g -Name 'Scheduling Category' -Value 'Medium'
    Set-ItemProperty -Path $g -Name 'SFIO Priority' -Value 'Normal'
    AddLog '已恢复多媒体系统调度默认'
  }
  if (IsEnabled 'xbox_services') {
    foreach ($s in @('XblAuthManager','XblGameSave','XboxGipSvc','XboxNetApiSvc')) {
      if (Get-Service -Name $s -ErrorAction SilentlyContinue) {
        Stop-Service -Name $s -Force -ErrorAction SilentlyContinue
        Set-Service -Name $s -StartupType Disabled -ErrorAction SilentlyContinue
      }
    }
    AddLog '已禁用 Xbox 相关后台服务'
  } else {
    foreach ($s in @('XblAuthManager','XblGameSave','XboxGipSvc','XboxNetApiSvc')) {
      if (Get-Service -Name $s -ErrorAction SilentlyContinue) { Set-Service -Name $s -StartupType Manual -ErrorAction SilentlyContinue }
    }
    AddLog '已恢复 Xbox 服务为手动启动'
  }
  if (IsEnabled 'sysmain') {
    if (Get-Service -Name 'SysMain' -ErrorAction SilentlyContinue) {
      Stop-Service -Name 'SysMain' -Force -ErrorAction SilentlyContinue
      Set-Service -Name 'SysMain' -StartupType Disabled -ErrorAction SilentlyContinue
    }
    AddLog '已关闭 SysMain'
  } else {
    if (Get-Service -Name 'SysMain' -ErrorAction SilentlyContinue) { Set-Service -Name 'SysMain' -StartupType Automatic -ErrorAction SilentlyContinue }
    AddLog '已恢复 SysMain'
  }
  if (IsEnabled 'wsearch') {
    if (Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue) {
      Stop-Service -Name 'WSearch' -Force -ErrorAction SilentlyContinue
      Set-Service -Name 'WSearch' -StartupType Disabled -ErrorAction SilentlyContinue
    }
    AddLog '已关闭 Windows 搜索索引'
  } else {
    if (Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue) { Set-Service -Name 'WSearch' -StartupType Automatic -ErrorAction SilentlyContinue }
    AddLog '已恢复 Windows 搜索索引'
  }
  if (IsEnabled 'game_priority') {
    $p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\deltaforceclient-win64-shipping.exe\\PerfOptions'
    if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null }
    SetDword $p 'CpuPriorityClass' 3
    SetDword $p 'IoPriority' 3
    AddLog '已将三角洲行动主进程设为高优先级'
  } else {
    $p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\deltaforceclient-win64-shipping.exe\\PerfOptions'
    if (Test-Path $p) { SetDword $p 'CpuPriorityClass' 2 }
    AddLog '已恢复三角洲行动进程优先级'
  }
  if (IsEnabled 'transparency') {
    SetDword 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' 'EnableTransparency' 0
    Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop\\WindowMetrics' -Name 'MinAnimate' -Value '0' -ErrorAction SilentlyContinue
    AddLog '已关闭系统透明与窗口动画'
  } else {
    SetDword 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' 'EnableTransparency' 1
    Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop\\WindowMetrics' -Name 'MinAnimate' -Value '1' -ErrorAction SilentlyContinue
    AddLog '已恢复系统透明效果'
  }
  if (IsEnabled 'temp_clean') {
    $before = 0
    $paths = @($env:TEMP, (Join-Path $env:SystemRoot 'Temp'))
    foreach ($dir in $paths) {
      if (-not (Test-Path $dir)) { continue }
      Get-ChildItem -Path $dir -Force -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -notmatch 'NVIDIA.*(Cache|DXCache|D3DSCache)|DXCache|D3DSCache|GLCache' -and $_.LastWriteTime -lt (Get-Date).AddHours(-12)
      } | ForEach-Object {
        try {
          $size = 0
          if ($_.PSIsContainer) { $size = (Get-ChildItem $_.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum } else { $size = $_.Length }
          Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
          $before += [int64]$size
        } catch {}
      }
    }
    AddLog ('已清理临时文件约 ' + [math]::Round($before / 1MB, 1) + ' MB（已跳过着色器缓存）')
  }
  $cpuSel = @($selection | Where-Object { $_.id -like 'cpu_*' })
  if ($cpuSel.Count -gt 0) {
    $subCpu = '54533251-82be-4824-96c1-47b60b740d00'
    $setBoost = 'be337238-0d82-4146-a960-4f3749d470c7'
    $setPark = '0cc5b647-c1df-4637-891a-dec35c318583'
    $subPcie = '501a4d13-42af-4429-9fd1-a8218c268e20'
    $setAspm = 'ee12f906-d277-404b-b6da-e5fa1a576df5'
    $subUsb = '2a737441-1930-4402-8d77-b2bebba308a3'
    $setUsb = '48e6b7a6-50f5-4782-a5d4-53bb8f07e226'
    function HasCpu($id) { return (@($cpuSel | Where-Object { $_.id -eq $id })).Count -gt 0 }
    if (HasCpu 'cpu_boost') {
      if (IsEnabled 'cpu_boost') { powercfg /setacvalueindex SCHEME_CURRENT $subCpu $setBoost 2 | Out-Null; AddLog 'CPU 睿频策略已设为“激进”（接通电源时）' }
      else { powercfg /setacvalueindex SCHEME_CURRENT $subCpu $setBoost 1 | Out-Null; AddLog '已恢复 CPU 睿频策略默认（启用）' }
    }
    if (HasCpu 'cpu_parking') {
      if (IsEnabled 'cpu_parking') { powercfg /setacvalueindex SCHEME_CURRENT $subCpu $setPark 100 | Out-Null; AddLog '已关闭核心停泊（全部核心保持可调度）' }
      else { powercfg /setacvalueindex SCHEME_CURRENT $subCpu $setPark 10 | Out-Null; AddLog '已恢复核心停泊默认' }
    }
    if (HasCpu 'cpu_priority') {
      $pp = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl'
      if (IsEnabled 'cpu_priority') { SetDword $pp 'Win32PrioritySeparation' 38; AddLog '已设置前台程序优先调度（Win32PrioritySeparation=38）' }
      else { SetDword $pp 'Win32PrioritySeparation' 2; AddLog '已恢复前台调度默认' }
    }
    if (HasCpu 'cpu_throttle') {
      $pt = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling'
      if (IsEnabled 'cpu_throttle') { SetDword $pt 'PowerThrottlingOff' 1; AddLog '已关闭 Windows 电源节流（重启后完全生效）' }
      else { SetDword $pt 'PowerThrottlingOff' 0; AddLog '已恢复 Windows 电源节流默认' }
    }
    if (HasCpu 'cpu_pcie') {
      if (IsEnabled 'cpu_pcie') { powercfg /setacvalueindex SCHEME_CURRENT $subPcie $setAspm 0 | Out-Null; AddLog '已关闭 PCIe 链接状态电源管理（ASPM）' }
      else { powercfg /setacvalueindex SCHEME_CURRENT $subPcie $setAspm 1 | Out-Null; AddLog '已恢复 PCIe 链接电源管理默认' }
    }
    if (HasCpu 'cpu_usb') {
      if (IsEnabled 'cpu_usb') { powercfg /setacvalueindex SCHEME_CURRENT $subUsb $setUsb 0 | Out-Null; AddLog '已关闭 USB 选择性暂停' }
      else { powercfg /setacvalueindex SCHEME_CURRENT $subUsb $setUsb 1 | Out-Null; AddLog '已恢复 USB 选择性暂停默认' }
    }
    powercfg /setactive SCHEME_CURRENT | Out-Null
    AddLog 'CPU / 平台电源设置已刷新到当前电源计划'
  }
  $r = @{ ok = $true; log = $log }
} catch {
  $r = @{ ok = $false; error = $_.Exception.Message; log = $log }
}
$r | ConvertTo-Json -Depth 4 -Compress | Out-File -FilePath '__OUTFILE__' -Encoding utf8
`;
}

ipcMain.handle('optimize:getState', async () => {
  const ps = `
$ErrorActionPreference='SilentlyContinue'
function D($path, $name, $default = 0) {
  try { $v = (Get-ItemProperty -Path $path -Name $name -ErrorAction Stop).$name; if ($null -eq $v) { return $default }; return [int64]$v } catch { return $default }
}
function SvcDisabled($name) {
  $s = Get-Service -Name $name -ErrorAction SilentlyContinue
  if (-not $s) { return $true }
  return ([string]$s.StartType -eq 'Disabled')
}
$active = (powercfg /getactivescheme) -join ' '
$mScheme = [regex]::Match($active, '([0-9a-fA-F]{8}-[0-9a-fA-F-]{27})')
$schemeGuid = if ($mScheme.Success) { $mScheme.Groups[1].Value } else { '' }
function PVal($sub, $setting, $default = 0) {
  if (-not $schemeGuid) { return $default }
  $p = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes\\' + $schemeGuid + '\\' + $sub + '\\' + $setting
  return (D $p 'ACSettingIndex' $default)
}
$slimSvc = @('DiagTrack','dmwappushservice','WerSvc','MapsBroker','RemoteRegistry','Fax','RetailDemo','Ndu')
$slimOff = 0
foreach ($sn in $slimSvc) { if (SvcDisabled $sn) { $slimOff++ } }
$state = @{
  system_slim = ($slimOff -ge ($slimSvc.Count - 1))
  gamemode = ((D 'HKCU:\\Software\\Microsoft\\GameBar' 'GameModeEnabled' 1) -eq 1)
  gamebar_dvr = ((D 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' 'AppCaptureEnabled' 1) -eq 0)
  hags = ((D 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' 'HwSchMode' 2) -eq 2)
  power_plan = ($active -match '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c|e9a42b02-d5df-448d-aa00-03f14749eb61')
  mouse_accel = ((Get-ItemProperty 'HKCU:\\Control Panel\\Mouse' -Name 'MouseSpeed' -ErrorAction SilentlyContinue).MouseSpeed -eq '0')
  network_throttle = ((D 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile' 'SystemResponsiveness' 20) -eq 0)
  xbox_services = (SvcDisabled 'XblAuthManager') -and (SvcDisabled 'XblGameSave')
  sysmain = (SvcDisabled 'SysMain')
  wsearch = (SvcDisabled 'WSearch')
  game_priority = ((D 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\deltaforceclient-win64-shipping.exe\\PerfOptions' 'CpuPriorityClass' 2) -eq 3)
  transparency = ((D 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' 'EnableTransparency' 1) -eq 0)
  temp_clean = $false
  cpu_boost = ((PVal '54533251-82be-4824-96c1-47b60b740d00' 'be337238-0d82-4146-a960-4f3749d470c7' 1) -eq 2)
  cpu_parking = ((PVal '54533251-82be-4824-96c1-47b60b740d00' '0cc5b647-c1df-4637-891a-dec35c318583' 10) -ge 100)
  cpu_priority = ((D 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl' 'Win32PrioritySeparation' 2) -eq 38)
  cpu_throttle = ((D 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling' 'PowerThrottlingOff' 0) -eq 1)
  cpu_pcie = ((PVal '501a4d13-42af-4429-9fd1-a8218c268e20' 'ee12f906-d277-404b-b6da-e5fa1a576df5' 1) -eq 0)
  cpu_usb = ((PVal '2a737441-1930-4402-8d77-b2bebba308a3' '48e6b7a6-50f5-4782-a5d4-53bb8f07e226' 1) -eq 0)
}
$state | ConvertTo-Json -Compress
`;
  const res = await runPS(ps);
  const state = parseJsonOutput(res, {});
  return { ok: true, state };
});

ipcMain.handle('optimize:apply', async (event, selection) => {
  if (!Array.isArray(selection)) return { ok: false, error: '参数错误' };
  const safe = selection
    .filter(x => x && (OPT_DEFS[x.id] || CPU_OPT_DEFS[x.id]))
    .map(x => ({ id: String(x.id), enabled: !!x.enabled }));
  if (!safe.length) return { ok: false, error: '未选择任何优化项' };
  const tmpDir = path.join(os.tmpdir(), 'framex-opt');
  fs.mkdirSync(tmpDir, { recursive: true });
  const stamp = Date.now();
  const ps1 = path.join(tmpDir, `apply-${stamp}.ps1`);
  const outFile = path.join(tmpDir, `result-${stamp}.json`);
  const selectionJson = JSON.stringify(safe).replace(/'/g, "''");
  let script = buildOptimizeScript2(selectionJson, outFile.replace(/'/g, "''"));
  fs.writeFileSync(ps1, '\ufeff' + script, 'utf8');
  const launcher = `
$ErrorActionPreference='Stop'
try {
  $args = @('-NoProfile','-ExecutionPolicy','Bypass','-File','"${ps1.replace(/'/g, "''")}"')
  $p = Start-Process powershell.exe -ArgumentList $args -Verb RunAs -Wait -PassThru -WindowStyle Hidden
  [PSCustomObject]@{ ok=$true; pid=$p.Id } | ConvertTo-Json -Compress
} catch {
  [PSCustomObject]@{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress
}
`;
  const res = await runPS(launcher, 120000);
  const launchResult = parseJsonOutput(res, null);
  if (!launchResult || !launchResult.ok) {
    const em = (launchResult && launchResult.error) || res.stderr || res.stdout || '未知错误';
    return { ok: false, error: /cancel/i.test(em) ? '已取消 UAC 提权，未做任何修改' : ('执行失败：' + em) };
  }
  if (fs.existsSync(outFile)) {
    let text = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
    const parsed = parseJsonOutput({ stdout: text }, null);
    if (parsed) return parsed;
  }
  return { ok: false, error: '未收到优化脚本结果（可能被安全软件拦截）' };
});

function buildOptimizeScript2(selectionJson, outFile) {
  const script = buildOptimizeScript();
  return script
    .replace('return (@($selection |', 'return (@($selection |')
    .replace('function IsEnabled($id) {\n  return (@($selection | Where-Object { $_.id -eq $id -and $_.enabled })).Count -gt 0\n}',
      `$selection = ConvertFrom-Json '${selectionJson}'\nfunction IsEnabled($id) {\n  return (@($selection | Where-Object { $_.id -eq $id -and $_.enabled })).Count -gt 0\n}`)
    .replace('__OUTFILE__', outFile);
}

async function runElevatedOptimizeScript(script, tag) {
  const tmpDir = path.join(os.tmpdir(), 'framex-opt');
  fs.mkdirSync(tmpDir, { recursive: true });
  const stamp = `${tag}-${Date.now()}`;
  const ps1 = path.join(tmpDir, `apply-${stamp}.ps1`);
  const outFile = path.join(tmpDir, `result-${stamp}.json`);
  fs.writeFileSync(ps1, '\ufeff' + script.replace(/__OUTFILE__/g, outFile.replace(/'/g, "''")), 'utf8');
  const launcher = `
$ErrorActionPreference='Stop'
try {
  $args = @('-NoProfile','-ExecutionPolicy','Bypass','-File','"${ps1.replace(/'/g, "''")}"')
  $p = Start-Process powershell.exe -ArgumentList $args -Verb RunAs -Wait -PassThru -WindowStyle Hidden
  [PSCustomObject]@{ ok=$true; pid=$p.Id } | ConvertTo-Json -Compress
} catch {
  [PSCustomObject]@{ ok=$false; error=$_.Exception.Message } | ConvertTo-Json -Compress
}
`;
  const res = await runPS(launcher, 120000);
  const launchResult = parseJsonOutput(res, null);
  if (!launchResult || !launchResult.ok) {
    const em = (launchResult && launchResult.error) || res.stderr || res.stdout || '未知错误';
    return { ok: false, error: /cancel/i.test(em) ? '已取消 UAC 提权，未做任何修改' : ('执行失败：' + em) };
  }
  if (fs.existsSync(outFile)) {
    const text = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
    const parsed = parseJsonOutput({ stdout: text }, null);
    if (parsed) return parsed;
  }
  return { ok: false, error: '未收到精简脚本结果（可能被安全软件拦截）' };
}

ipcMain.handle('optimize:applySlim', async () => {
  const backupPath = path.join(app.getPath('userData'), 'slim-backup.json');
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  const outFile = '__OUTFILE__';
  const script = buildSlimScript('apply', backupPath, outFile);
  return runElevatedOptimizeScript(script, 'slim');
});

ipcMain.handle('optimize:restoreSlim', async () => {
  const backupPath = path.join(app.getPath('userData'), 'slim-backup.json');
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  const outFile = '__OUTFILE__';
  const script = buildSlimScript('restore', backupPath, outFile);
  return runElevatedOptimizeScript(script, 'slim-restore');
});

// ---------------------------------------------------------------------------
// window controls
// ---------------------------------------------------------------------------

ipcMain.handle('window:minimize', () => { if (mainWindow) mainWindow.minimize(); });
ipcMain.handle('window:toggleMaximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('window:close', () => { if (mainWindow) mainWindow.close(); });
ipcMain.handle('app:openExternal', (e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
});
ipcMain.handle('app:openPath', (e, p) => {
  if (typeof p === 'string' && fs.existsSync(p)) shell.openPath(p);
});
ipcMain.handle('app:uninstall', async () => {
  try {
    const exeDir = path.dirname(process.execPath);
    const candidates = [
      path.join(exeDir, '卸载 清约调试 OS.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'QingyueDebugOS', '卸载 清约调试 OS.exe')
    ];
    for (const p of candidates) {
      if (p && fs.existsSync(p)) {
        const err = await shell.openPath(p);
        return err ? { ok: false, error: err } : { ok: true, path: p };
      }
    }
    return { ok: false, error: '未找到卸载程序，请到 Windows 设置 → 应用 → 已安装的应用 中卸载' };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('app:getDownloads', () => app.getPath('downloads'));
ipcMain.handle('app:copyText', (e, text) => {
  try { clipboard.writeText(String(text == null ? '' : text)); return { ok: true }; }
  catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
});
ipcMain.handle('app:saveFeedback', (e, payload) => {
  try {
    const fb = payload && typeof payload === 'object' ? payload : {};
    const dir = path.join(app.getPath('userData'), 'feedbacks');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `feedback-${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify({
      type: String(fb.type || '其他').slice(0, 80),
      description: String(fb.description || '').slice(0, 5000),
      contact: String(fb.contact || '').slice(0, 200),
      system: String(fb.system || '').slice(0, 500),
      appVersion: app.getVersion(),
      createdAt: new Date().toISOString()
    }, null, 2), 'utf8');
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, error: '保存反馈失败：' + String((err && err.message) || err) };
  }
});

// ---------------------------------------------------------------------------
// Settings, tray, update check & in-app updater
// ---------------------------------------------------------------------------

function getUpdateConfig() {
  try {
    const p = path.join(__dirname, 'resources', 'update-config.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    return {
      defaultSource: typeof raw.defaultSource === 'string' ? raw.defaultSource.trim() : '',
      releasesPage: typeof raw.releasesPage === 'string' ? raw.releasesPage.trim() : ''
    };
  } catch (_) {
    return { defaultSource: '', releasesPage: '' };
  }
}

// 将 GitHub/Gitee 仓库链接统一转成 API 地址；也兼容 owner/repo 简写和任意 JSON 清单 URL
function normalizeUpdateSource(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return `https://api.github.com/repos/${s}/releases/latest`;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) return '';
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'github.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) return `https://api.github.com/repos/${parts[0]}/${parts[1].replace(/\.git$/i, '')}/releases/latest`;
    }
    if (host === 'gitee.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) return `https://gitee.com/api/v5/repos/${parts[0]}/${parts[1].replace(/\.git$/i, '')}/releases/latest`;
    }
    return s;
  } catch (_) {
    return '';
  }
}

ipcMain.handle('settings:get', async () => {
  const cfg = getUpdateConfig();
  return {
    ok: true,
    version: app.getVersion(),
    settings: {
      autoStart: getAutoStartState(),
      tray: !!appSettings.tray,
      updateUrl: appSettings.updateUrl || '',
      defaultSource: cfg.defaultSource || '',
      effectiveSource: (appSettings.updateUrl || cfg.defaultSource || ''),
      hasDefaultSource: !!cfg.defaultSource,
      updateSaveDir: appSettings.updateSaveDir || '',
      defaultUpdateSaveDir: defaultUpdateSaveDir(),
      effectiveUpdateSaveDir: getUpdateSaveDir()
    }
  };
});

ipcMain.handle('settings:chooseUpdateDir', async () => {
  try {
    const current = getUpdateSaveDir();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择更新包下载位置',
      defaultPath: current,
      buttonLabel: '选择此文件夹',
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
    return { ok: true, path: res.filePaths[0] };
  } catch (err) {
    return { ok: false, error: '选择文件夹失败：' + String((err && err.message) || err) };
  }
});

ipcMain.handle('settings:set', async (event, patch) => {
  if (!patch || typeof patch !== 'object') return { ok: false, error: '参数错误' };
  let updateUrl = '';
  let updateSaveDir = appSettings.updateSaveDir || '';
  if (typeof patch.updateSaveDir === 'string') {
    const dir = patch.updateSaveDir.trim();
    if (dir) {
      if (!path.isAbsolute(dir)) return { ok: false, error: '下载位置请选择电脑上的绝对路径文件夹' };
      try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, '.qingyue-write-test-' + Date.now());
        fs.writeFileSync(probe, 'ok');
        fs.unlinkSync(probe);
      } catch (_) {
        return { ok: false, error: '这个文件夹无法写入，请换一个位置（不要选系统受保护目录）' };
      }
    }
    updateSaveDir = dir.slice(0, 1000);
  }
  if (typeof patch.autoStart === 'boolean') {
    if (!applyAutoStart(patch.autoStart)) return { ok: false, error: '写入开机启动项失败（可能被安全软件拦截）' };
  }
  if (typeof patch.tray === 'boolean') appSettings.tray = patch.tray;
  appSettings.updateUrl = updateUrl;
  appSettings.updateSaveDir = updateSaveDir;
  saveAppSettings();
  syncTray();
  if (!appSettings.tray && mainWindow && !mainWindow.isVisible()) showMainWindow();
  const cfg = getUpdateConfig();
  return {
    ok: true,
    version: app.getVersion(),
    settings: {
      autoStart: getAutoStartState(),
      tray: !!appSettings.tray,
      updateUrl: appSettings.updateUrl,
      defaultSource: cfg.defaultSource || '',
      effectiveSource: (appSettings.updateUrl || cfg.defaultSource || ''),
      hasDefaultSource: !!cfg.defaultSource,
      updateSaveDir: appSettings.updateSaveDir || '',
      defaultUpdateSaveDir: defaultUpdateSaveDir(),
      effectiveUpdateSaveDir: getUpdateSaveDir()
    }
  };
});

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.\-+]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[.\-+]/).map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function fetchJson(url, redirects = 0, extraHeaders = null) {
  return new Promise((resolve, reject) => {
    if (redirects > 4) return reject(new Error('重定向次数过多'));
    let parsedUrl;
    try { parsedUrl = new URL(url); } catch (_) { return reject(new Error('地址格式无效')); }
    if (!/^https?:$/.test(parsedUrl.protocol)) return reject(new Error('只支持 http / https 地址'));
    const mod = parsedUrl.protocol === 'https:' ? https : require('http');
    const req = mod.get(parsedUrl, {
      headers: Object.assign({
        'User-Agent': `QingyueDebugOS/${app.getVersion()} (Windows)`,
        'Accept': 'application/json, text/plain, */*',
        'Cache-Control': 'no-cache'
      }, extraHeaders || {}),
      timeout: 15000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchJson(new URL(res.headers.location, parsedUrl).toString(), redirects + 1, extraHeaders).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        const code = res.statusCode;
        res.resume();
        if (code === 404) return reject(new Error('HTTP 404（仓库或 Release 不存在）'));
        if (code === 403) return reject(new Error('HTTP 403（可能是访问频率受限，可稍后重试）'));
        return reject(new Error('HTTP ' + code));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
        if (data.length > 500000) { req.destroy(); reject(new Error('更新源返回内容过大')); }
      });
      res.on('end', () => {
        try { resolve(JSON.parse(data.replace(/^\uFEFF/, ''))); }
        catch (_) { reject(new Error('更新源返回的不是有效 JSON')); }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
  });
}

function parseUpdateFeed(data) {
  if (!data || typeof data !== 'object') return null;
  const rawVer = String(data.version || data.latestVersion || data.tag_name || data.tagName || '').trim();
  const verMatch = rawVer.match(/\d+(?:\.\d+){1,3}/);
  const version = verMatch ? verMatch[0] : rawVer.replace(/^v/i, '');
  const notes = String(data.notes || data.changelog || data.body || data.description || '').slice(0, 2000);
  let sha256 = typeof data.sha256 === 'string' ? data.sha256.trim() : '';
  let releasePage = typeof data.html_url === 'string' ? data.html_url : '';
  if (!releasePage && typeof data.releasePage === 'string') releasePage = data.releasePage;
  let downloadUrl = '';
  let assetName = '';
  let assetSize = 0;
  if (Array.isArray(data.assets)) {
    const assets = data.assets.filter(a => a && (a.browser_download_url || a.download_url));
    const zips = assets.filter(a => /\.zip($|\?)/i.test(String(a.name || a.browser_download_url || a.download_url || '')));
    const chosen = zips.find(a => /win|windows|win64|win32/i.test(String(a.name || ''))) || zips[0] || null;
    if (chosen) {
      downloadUrl = chosen.browser_download_url || chosen.download_url || '';
      assetName = String(chosen.name || '');
      assetSize = Number(chosen.size) || 0;
      const digest = typeof chosen.digest === 'string' ? chosen.digest.trim() : '';
      if (/^sha256:[0-9a-f]{64}$/i.test(digest)) sha256 = digest.slice(7);
    }
  }
  if (!downloadUrl) {
    const candidate = data.downloadUrl || data.download_url || data.url || '';
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) {
      if (/\.zip($|\?)/i.test(candidate) || data.downloadUrl || data.download_url) downloadUrl = candidate;
      else if (!releasePage) releasePage = candidate;
    }
  }
  if (!releasePage && typeof data.url === 'string' && /^https?:\/\//i.test(data.url) && !/\.zip($|\?)/i.test(data.url)) releasePage = data.url;
  return { version, notes, downloadUrl, assetName, assetSize, sha256, releasePage };
}

ipcMain.handle('app:checkUpdate', async (event, overrideUrl) => {
  const cfg = getUpdateConfig();
  const configured = cfg.defaultSource || (overrideUrl != null ? String(overrideUrl).trim() : '');
  if (!configured) return { ok: false, error: '内置更新源未配置，请稍后重试' };
  const apiUrl = normalizeUpdateSource(configured);
  if (!apiUrl) return { ok: false, error: '内置更新源地址无效，请稍后重试或更新软件' };
  try {
    const data = await fetchJson(apiUrl, 0, { 'Accept': 'application/vnd.github+json, application/json' });
    const parsed = parseUpdateFeed(data);
    if (!parsed || !parsed.version) return { ok: false, error: '更新源缺少版本号（version / tag_name）' };
    const current = app.getVersion();
    return {
      ok: true,
      currentVersion: current,
      latestVersion: parsed.version,
      hasUpdate: compareVersions(parsed.version, current) > 0,
      notes: parsed.notes,
      url: parsed.releasePage || parsed.downloadUrl || '',
      releasePage: parsed.releasePage || cfg.releasesPage || '',
      downloadUrl: parsed.downloadUrl || '',
      assetName: parsed.assetName || '',
      assetSize: parsed.assetSize || 0,
      sha256: parsed.sha256 || '',
      sourceUrl: apiUrl
    };
  } catch (e) {
    return { ok: false, error: '检查更新失败：' + (e && e.message ? e.message : e) };
  }
});

// ---------------------------------------------------------------------------
// In-app update download & install
// ---------------------------------------------------------------------------

const UPDATE_ID = 'app-update';
let updateCancelRequested = false;
function sendUpdateProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:progress', payload);
}

function safeUpdateFileName(name, version) {
  let n = String(name || '').split(/[\\/]/).pop();
  n = n.replace(/[<>:"|?*\x00-\x1f]/g, '_').trim();
  if (!n || !/\.zip$/i.test(n)) {
    const v = String(version || '').replace(/[^\w.-]/g, '');
    n = `清约调试OS-v${v || 'new'}-win64.zip`;
  }
  return n.slice(0, 120);
}

function sha256File(file) {
  const crypto = require('crypto');
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

const UPDATE_MIRRORS = [
  { name: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { name: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
  { name: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' }
];
const UPDATE_PROBE_BYTES = 256 * 1024;
const UPDATE_PROBE_TIMEOUT_MS = 4500;
const UPDATE_STALL_MS = 5000;
const UPDATE_SLOW_WINDOW_MS = 7000;
const UPDATE_SLOW_MIN_BYTES = 96 * 1024;

// 小流量测速：只拉前 256KB，测完立即断开，返回实际吞吐与是否支持 Range
function probeUpdateUrlSpeed(url, headers, redirects = 0, startAt = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 4) return reject(new Error('重定向次数过多'));
    let parsed;
    try { parsed = new URL(url); } catch (_) { return reject(new Error('测速地址无效')); }
    if (!/^https?:$/.test(parsed.protocol)) return reject(new Error('只支持 http / https 测速'));
    const mod = parsed.protocol === 'https:' ? https : require('http');
    const started = startAt || Date.now();
    let settled = false;
    let req = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { if (req) req.destroy(); } catch (_) {}
      reject(new Error('测速超时'));
    }, UPDATE_PROBE_TIMEOUT_MS);
    const done = (ok, data, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (req) req.destroy(); } catch (_) {}
      if (ok) resolve(data); else reject(err || new Error('测速失败'));
    };
    try {
      req = mod.get(parsed, {
        headers: Object.assign({}, headers || {}, { Range: `bytes=0-${UPDATE_PROBE_BYTES - 1}` })
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          clearTimeout(timer);
          settled = true;
          try { req.destroy(); } catch (_) {}
          return probeUpdateUrlSpeed(new URL(res.headers.location, parsed).toString(), headers, redirects + 1, started).then(resolve, reject);
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          return done(false, null, new Error('HTTP ' + res.statusCode));
        }
        let bytes = 0;
        const supportsRange = res.statusCode === 206;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes >= UPDATE_PROBE_BYTES) {
            const ms = Math.max(1, Date.now() - started);
            done(true, { speed: bytes / (ms / 1000), bytes, ms, supportsRange });
          }
        });
        res.on('end', () => {
          if (bytes >= 16 * 1024) {
            const ms = Math.max(1, Date.now() - started);
            done(true, { speed: bytes / (ms / 1000), bytes, ms, supportsRange });
          } else {
            done(false, null, new Error('测速数据过少'));
          }
        });
        res.on('error', (err) => done(false, null, err));
      });
      req.on('error', (err) => done(false, null, err));
      req.setTimeout(UPDATE_PROBE_TIMEOUT_MS, () => {
        try { req.destroy(); } catch (_) {}
        done(false, null, new Error('测速超时'));
      });
    } catch (e) {
      done(false, null, e);
    }
  });
}

function downloadRangeToFile(url, start, end, dest, tracker, headers, timeoutMs, onBytes, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('重定向次数过多'));
    let parsed;
    try { parsed = new URL(url); } catch (_) { return reject(new Error('下载地址格式无效')); }
    if (!/^https?:$/.test(parsed.protocol)) return reject(new Error('只支持 http / https 下载'));
    const mod = parsed.protocol === 'https:' ? https : require('http');
    const req = mod.get(parsed, {
      headers: Object.assign({}, headers || {}, { Range: `bytes=${start}-${end}` })
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadRangeToFile(new URL(res.headers.location, parsed).toString(), start, end, dest, tracker, headers, timeoutMs, onBytes, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode !== 206) {
        res.resume();
        return reject(new Error('分片下载返回 HTTP ' + res.statusCode));
      }
      const expected = end - start + 1;
      let received = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (chunk) => {
        received += chunk.length;
        try { onBytes(chunk.length); } catch (_) {}
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          if (received !== expected) return reject(new Error(`分片大小不一致（${received}/${expected}）`));
          resolve();
        });
      });
      res.on('error', (err) => { out.destroy(); reject(err); });
      out.on('error', (err) => reject(err));
    });
    if (tracker && tracker.reqs) tracker.reqs.add(req);
    req.on('close', () => { if (tracker && tracker.reqs) tracker.reqs.delete(req); });
    req.on('error', (err) => reject(err));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('连接超时')));
  });
}

async function downloadMultipart(url, destPart, totalSize, id, tracker, headers, onProgress) {
  if (!Number.isFinite(totalSize) || totalSize < 1024 * 1024) throw new Error('缺少更新包大小，无法分片下载');
  const chunkSize = 4 * 1024 * 1024;
  const concurrency = 8;
  const tmpDir = destPart + '.parts';
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  fs.mkdirSync(tmpDir, { recursive: true });
  const ranges = [];
  for (let start = 0; start < totalSize; start += chunkSize) {
    const end = Math.min(totalSize - 1, start + chunkSize - 1);
    ranges.push({ index: ranges.length, start, end, file: path.join(tmpDir, `part-${String(ranges.length).padStart(4, '0')}`) });
  }
  let received = 0;
  let lastTick = 0;
  let lastActivity = Date.now();
  let windowStart = Date.now();
  let windowBytes = 0;
  let stallTimer = null;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastTick < 200) return;
    lastTick = now;
    try {
      onProgress({ id, status: 'downloading', received: Math.min(received, totalSize), total: totalSize, percent: totalSize ? Math.min(100, (received / totalSize) * 100) : 0 });
    } catch (_) {}
  };
  let nextIndex = 0;
  let failed = null;
  const stopAll = () => { for (const r of tracker.reqs) { try { r.destroy(new Error('下载中止')); } catch (_) {} } };
  const worker = async () => {
    while (!failed && !tracker.cancelled) {
      const i = nextIndex++;
      if (i >= ranges.length) return;
      const r = ranges[i];
      let lastErr = null;
      let done = false;
      for (let attempt = 0; attempt < 2 && !failed && !tracker.cancelled; attempt++) {
        let partReceived = 0;
        try {
          try { fs.rmSync(r.file, { force: true }); } catch (_) {}
          await downloadRangeToFile(url, r.start, r.end, r.file, tracker, headers, 15000, (n) => {
            partReceived += n;
            received += n;
            lastActivity = Date.now();
            report();
          });
          const st = fs.statSync(r.file);
          if (st.size !== r.end - r.start + 1) throw new Error('分片大小不一致');
          done = true;
          break;
        } catch (e) {
          received = Math.max(0, received - partReceived);
          lastErr = e;
          try { fs.rmSync(r.file, { force: true }); } catch (_) {}
          if (failed || tracker.cancelled) return;
          await new Promise(res => setTimeout(res, 400));
        }
      }
      if (done) continue;
      if (!failed && !tracker.cancelled) {
        failed = lastErr || new Error('分片下载失败');
        stopAll();
      }
      return;
    }
  };
  stallTimer = setInterval(() => {
    if (failed || tracker.cancelled) return;
    const now = Date.now();
    if (now - lastActivity >= UPDATE_STALL_MS) {
      failed = new Error(`当前线路连续 ${Math.round(UPDATE_STALL_MS / 1000)} 秒没有速度，自动切换线路`);
      stopAll();
      return;
    }
    if (now - windowStart >= UPDATE_SLOW_WINDOW_MS) {
      const delta = received - windowBytes;
      if (received > 0 && delta < UPDATE_SLOW_MIN_BYTES) {
        failed = new Error('当前线路速度过慢，自动切换线路');
        stopAll();
        return;
      }
      windowStart = now;
      windowBytes = received;
    }
  }, 500);
  try {
    const workers = [];
    for (let i = 0; i < Math.min(concurrency, ranges.length); i++) workers.push(worker());
    await Promise.all(workers);
    if (tracker.cancelled) throw new Error('已取消');
    if (failed) throw failed;
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(destPart);
      out.on('error', reject);
      out.on('finish', resolve);
      let idx = 0;
      const next = () => {
        if (idx >= ranges.length) { out.end(); return; }
        const rs = fs.createReadStream(ranges[idx++].file);
        rs.on('error', reject);
        rs.on('end', next);
        rs.pipe(out, { end: false });
      };
      next();
    });
    report(true);
  } finally {
    if (stallTimer) clearInterval(stallTimer);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

ipcMain.handle('app:downloadUpdate', async (event, payload) => {
  const { url, fileName, version, sha256, size } = payload || {};
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: '更新包下载地址无效' };
  updateCancelRequested = false;
  const outName = safeUpdateFileName(fileName, version);
  const destDir = getUpdateSaveDir();
  try { fs.mkdirSync(destDir, { recursive: true }); } catch (_) {}
  const dest = path.join(destDir, outName);
  const part = dest + '.part';
  const totalSize = Number(size) || 0;
  // GitHub Release 附件先对加速镜像测速，按实测速度从快到慢尝试；
  // 每条线路下载时实时监控，连续几秒没速度或明显过慢就自动换下一条，最后回退 GitHub 直连。
  const updateHeaders = {
    'User-Agent': `QingyueDebugOS/${app.getVersion()} (Windows)`,
    'Accept': 'application/octet-stream, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9'
  };
  const candidates = [];
  if (/^https:\/\/github\.com\//i.test(url)) {
    activeDownloads.delete(UPDATE_ID);
    sendUpdateProgress({ id: UPDATE_ID, status: 'testing', received: 0, total: 0, percent: 0, fileName: outName, detail: '正在测速选择最快下载线路…' });
    const probes = await Promise.all(UPDATE_MIRRORS.map(async (m) => {
      const murl = m.prefix + url;
      try {
        const r = await probeUpdateUrlSpeed(murl, updateHeaders);
        return { url: murl, name: m.name, ok: true, speed: r.speed, supportsRange: r.supportsRange };
      } catch (e) {
        return { url: murl, name: m.name, ok: false, error: String((e && e.message) || e) };
      }
    }));
    const okList = probes.filter(p => p.ok).sort((a, b) => b.speed - a.speed);
    const badList = probes.filter(p => !p.ok);
    for (const p of okList.concat(badList)) {
      candidates.push({ url: p.url, mirror: true, name: p.name, speed: p.speed || 0, supportsRange: p.supportsRange === true });
    }
    candidates.push({ url, mirror: false, name: 'GitHub 直连', speed: 0, supportsRange: true });
    sendUpdateProgress({
      id: UPDATE_ID, status: 'testing', received: 0, total: 0, percent: 0, fileName: outName,
      detail: okList.length ? `测速完成，优先使用 ${okList[0].name}（约 ${(okList[0].speed / 1024).toFixed(0)} KB/s）` : '加速线路测速未通过，将逐条尝试并自动回退',
      line: candidates[0].name
    });
    if (updateCancelRequested) {
      activeDownloads.delete(UPDATE_ID);
      return { ok: false, cancelled: true, error: '已取消下载' };
    }
  } else {
    candidates.push({ url, mirror: false, name: '更新服务器', speed: 0, supportsRange: true });
  }
  let lastErr = null;
  try {
    for (let i = 0; i < candidates.length; i++) {
      if (updateCancelRequested) throw new Error('已取消');
      const cand = candidates[i];
      const lineName = cand.name || (cand.mirror ? '加速线路' : 'GitHub 直连');
      const emit = (p) => sendUpdateProgress(Object.assign({ line: lineName, mirror: !!cand.mirror }, p || {}));
      let singleTimer = null;
      try {
        if (fs.existsSync(part)) fs.unlinkSync(part);
        activeDownloads.delete(UPDATE_ID);
        sendUpdateProgress({ id: UPDATE_ID, status: 'connecting', received: 0, total: totalSize || 0, percent: 0, fileName: outName, attempt: i, mirror: !!cand.mirror, line: lineName });
        if (cand.mirror && cand.supportsRange !== false && totalSize >= 1024 * 1024) {
          const tracker = { multipart: true, reqs: new Set(), cancelled: false };
          activeDownloads.set(UPDATE_ID, tracker);
          try {
            await downloadMultipart(cand.url, part, totalSize, UPDATE_ID, tracker, updateHeaders, emit);
          } finally {
            if (activeDownloads.get(UPDATE_ID) === tracker) activeDownloads.delete(UPDATE_ID);
          }
        } else {
          let lastBytes = -1;
          let lastChange = Date.now();
          const wrappedEmit = (p) => {
            if (p && p.status === 'downloading') {
              if (p.received > lastBytes) { lastBytes = p.received; lastChange = Date.now(); }
            }
            emit(p);
          };
          singleTimer = setInterval(() => {
            if (Date.now() - lastChange < UPDATE_STALL_MS) return;
            lastChange = Date.now() + 60000;
            const d = activeDownloads.get(UPDATE_ID);
            if (d) {
              try { if (d.req) d.req.destroy(new Error(`当前线路连续 ${Math.round(UPDATE_STALL_MS / 1000)} 秒没有速度，自动切换线路`)); } catch (_) {}
            }
          }, 500);
          try {
            await downloadOnce(cand.url, part, UPDATE_ID, 0, wrappedEmit, updateHeaders, 12000);
          } finally {
            if (singleTimer) { clearInterval(singleTimer); singleTimer = null; }
          }
        }
        if (!fs.existsSync(part)) throw new Error('没有收到更新文件');
        const actualSize = fs.statSync(part).size;
        if (actualSize < 100000) throw new Error('下载的文件太小，可能不是有效的更新包');
        if (totalSize >= 1024 * 1024 && actualSize !== totalSize) throw new Error(`更新包大小不一致（${actualSize}/${totalSize}）`);
        const fd = fs.openSync(part, 'r');
        const sig = Buffer.alloc(4);
        fs.readSync(fd, sig, 0, 4, 0);
        fs.closeSync(fd);
        if (sig[0] !== 0x50 || sig[1] !== 0x4B) throw new Error('下载的文件不是有效的 ZIP 压缩包');
        if (sha256) {
          const actual = sha256File(part);
          if (actual.toLowerCase() !== String(sha256).toLowerCase()) throw new Error('更新包 SHA-256 校验失败，文件可能不完整');
        }
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        fs.renameSync(part, dest);
        sendUpdateProgress({ id: UPDATE_ID, status: 'done', received: actualSize, total: actualSize, percent: 100, fileName: outName, line: lineName });
        return { ok: true, path: dest, fileName: outName, size: actualSize, line: lineName };
      } catch (e) {
        if (singleTimer) clearInterval(singleTimer);
        lastErr = e;
        try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch (_) {}
        const msg = String((e && e.message) || e || '');
        if (/已取消|cancel/i.test(msg)) break;
      }
    }
    throw lastErr || new Error('所有下载线路均失败');
  } catch (e) {
    const msg = String((e && e.message) || e || '未知错误');
    const cancelled = /已取消|cancel/i.test(msg);
    if (!cancelled) sendUpdateProgress({ id: UPDATE_ID, status: 'error', error: msg });
    return { ok: false, cancelled, error: cancelled ? '已取消下载' : ('下载失败：' + msg) };
  }
});

ipcMain.handle('app:cancelUpdate', async () => {
  updateCancelRequested = true;
  const d = activeDownloads.get(UPDATE_ID);
  if (d) {
    if (d.multipart) d.cancelled = true;
    try { if (d.req) d.req.destroy(new Error('已取消')); } catch (_) {}
    try { if (d.out) d.out.destroy(); } catch (_) {}
    try { if (d.reqs) for (const r of d.reqs) r.destroy(new Error('已取消')); } catch (_) {}
    activeDownloads.delete(UPDATE_ID);
  }
  sendUpdateProgress({ id: UPDATE_ID, status: 'cancelled' });
  return { ok: true };
});

function buildUpdaterScript(p) {
  const q = (s) => "'" + String(s == null ? '' : s).replace(/'/g, "''") + "'";
  return `$WaitPid = ${Number(p.waitPid) || 0}
$ZipPath = ${q(p.zipPath)}
$AppDir = ${q(p.appDir)}
$ExeName = ${q(p.exeName)}
$LogPath = ${q(p.logPath)}
$ErrorActionPreference = 'Stop'
try {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class QingyueConsoleHider {
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public static void Hide() {
    IntPtr h = GetConsoleWindow();
    if (h != IntPtr.Zero) ShowWindow(h, 0);
  }
}
"@
  [QingyueConsoleHider]::Hide()
} catch {}
$script:BackupDir = $null
$script:Renamed = $false
function Write-Log([string]$s) {
  try { Add-Content -LiteralPath $LogPath -Value (('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $s)) -Encoding UTF8 } catch {}
}
function Restore-Old {
  if ($script:Renamed -and $script:BackupDir -and (Test-Path -LiteralPath $script:BackupDir)) {
    try {
      if (Test-Path -LiteralPath $AppDir) {
        $leftExe = Join-Path $AppDir $ExeName
        if (-not (Test-Path -LiteralPath $leftExe)) { Remove-Item -LiteralPath $AppDir -Recurse -Force -ErrorAction SilentlyContinue }
      }
      if (-not (Test-Path -LiteralPath $AppDir)) {
        Rename-Item -LiteralPath $script:BackupDir -NewName (Split-Path -Leaf $AppDir) -ErrorAction Stop
        Write-Log 'restored old app folder'
      }
    } catch { Write-Log ('restore failed: ' + $_.Exception.Message) }
  }
}
try {
  Write-Log ('updater start, waiting pid ' + $WaitPid)
  try { Wait-Process -Id $WaitPid -Timeout 40 -ErrorAction SilentlyContinue } catch {}
  $extract = Join-Path $env:TEMP ('qingyue-update\\extract-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $extract -Force | Out-Null
  Write-Log ('extracting ' + $ZipPath)
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $extract)
  $found = Get-ChildItem -LiteralPath $extract -Recurse -Filter $ExeName -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $found) { throw ('更新包中未找到 ' + $ExeName) }
  $newRoot = $found.Directory.FullName
  Write-Log ('new root: ' + $newRoot)
  $leaf = Split-Path -Leaf $AppDir
  $parent = Split-Path -Parent $AppDir
  $backupName = $leaf + '.old-' + (Get-Date -Format 'yyyyMMddHHmmss')
  $script:BackupDir = Join-Path $parent $backupName
  $renamedOk = $false
  for ($i = 0; $i -lt 20; $i++) {
    try {
      Rename-Item -LiteralPath $AppDir -NewName $backupName -ErrorAction Stop
      $script:Renamed = $true
      $renamedOk = $true
      break
    } catch {
      Start-Sleep -Milliseconds 800
    }
  }
  if (-not $renamedOk) { throw '无法替换程序文件夹（可能仍在被占用或没有写入权限）' }
  Write-Log ('renamed old folder to ' + $backupName)
  try {
    Move-Item -LiteralPath $newRoot -Destination $AppDir -ErrorAction Stop
  } catch {
    Write-Log ('move new app failed: ' + $_.Exception.Message)
    Restore-Old
    throw
  }
  Write-Log 'new app placed'
  $exe = Join-Path $AppDir $ExeName
  if (-not (Test-Path -LiteralPath $exe)) { throw '更新后未找到主程序' }
  Start-Process -FilePath $exe -WorkingDirectory $AppDir
  Write-Log 'started new app'
  Start-Sleep -Seconds 4
  try { Remove-Item -LiteralPath $script:BackupDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  try { Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  try {
    if (Test-Path -LiteralPath $ZipPath) {
      Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
      Write-Log ('removed update package: ' + $ZipPath)
    }
  } catch { Write-Log ('remove package skipped: ' + $_.Exception.Message) }
  Write-Log 'update done'
} catch {
  $msg = $_.Exception.Message
  Write-Log ('FAILED: ' + $msg)
  Restore-Old
  $oldExe = Join-Path $AppDir $ExeName
  if (Test-Path -LiteralPath $oldExe) { try { Start-Process -FilePath $oldExe -WorkingDirectory $AppDir } catch {} }
  try {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show(('自动更新失败：' + $msg + [Environment]::NewLine + [Environment]::NewLine + '已尽量恢复旧版本。可重新打开软件后使用“打开下载页”手动下载新版压缩包覆盖。' + [Environment]::NewLine + '日志：' + $LogPath), '清约调试 OS 更新失败') | Out-Null
  } catch {}
}
exit 0
`;
}

ipcMain.handle('app:installUpdate', async (event, zipPath) => {
  if (process.platform !== 'win32') return { ok: false, error: '自动更新仅支持 Windows' };
  if (!app.isPackaged) return { ok: false, error: '开发模式不支持自动覆盖安装，请用打包版测试自动更新' };
  const resolved = zipPath ? path.resolve(String(zipPath)) : '';
  if (!resolved || !fs.existsSync(resolved)) return { ok: false, error: '更新包不存在，可能已被清理' };
  const allowedRoots = [getUpdateSaveDir(), app.getPath('downloads')].map(r => path.resolve(r));
  const inAllowedRoot = allowedRoots.some(root => {
    const rel = path.relative(root, resolved);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (!inAllowedRoot) return { ok: false, error: '更新包路径不被允许' };
  if (!/\.zip$/i.test(resolved)) return { ok: false, error: '更新包不是 ZIP 文件' };
  const appDir = path.dirname(process.execPath);
  const exeName = path.basename(process.execPath);
  try {
    const probe = path.join(appDir, '.update-write-test-' + Date.now());
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
  } catch (_) {
    return { ok: false, error: '当前软件目录没有写入权限，无法自动替换。请把软件解压到普通文件夹后再试，或使用“打开下载页”手动覆盖更新。' };
  }
  try {
    const tmpRoot = path.join(app.getPath('temp'), 'qingyue-update');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const ps1 = path.join(tmpRoot, 'apply-update.ps1');
    const logPath = path.join(tmpRoot, 'update.log');
    fs.writeFileSync(ps1, '\ufeff' + buildUpdaterScript({
      waitPid: process.pid,
      zipPath: resolved,
      appDir,
      exeName,
      logPath
    }), 'utf8');
    try { fs.writeFileSync(logPath, '', 'utf8'); } catch (_) {}
    // 用系统自带的 wscript 作为隐藏启动器：不显示命令行窗口，也不经过 cmd，
    // PowerShell 更新脚本以完全隐藏的方式在后台运行，完成后自行退出。
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const wscriptExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
    const vbsPath = path.join(tmpRoot, 'launch-update.vbs');
    const cmdLine = `"${psExe}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${ps1}"`;
    const vbs = `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "${cmdLine.replace(/"/g, '""')}", 0, False\r\n`;
    fs.writeFileSync(vbsPath, vbs, 'ascii');
    const child = spawn(wscriptExe, ['//B', '//NoLogo', vbsPath], { stdio: 'ignore', windowsHide: true });
    let spawnError = null;
    child.on('error', (e) => { spawnError = e; });
    child.unref();
    let ready = false;
    for (let i = 0; i < 50; i++) {
      await new Promise(r => setTimeout(r, 120));
      try {
        if (fs.existsSync(logPath) && fs.statSync(logPath).size > 0) { ready = true; break; }
      } catch (_) {}
    }
    if (!ready) {
      return { ok: false, error: spawnError ? ('更新程序启动失败：' + spawnError.message) : '更新程序未能启动（可能被安全软件拦截），请关闭拦截后重试，或使用“打开下载页”手动更新。' };
    }
    isQuitting = true;
    setTimeout(() => { app.quit(); }, 250);
    return { ok: true, logPath };
  } catch (e) {
    return { ok: false, error: '启动更新程序失败：' + ((e && e.message) || e) };
  }
});
