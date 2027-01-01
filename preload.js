const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getInfo: () => ipcRenderer.invoke('system:getInfo'),
  downloadDriver: (opts) => ipcRenderer.invoke('driver:download', opts),
  cancelDownload: (id) => ipcRenderer.invoke('driver:cancel', id),
  pickInstaller: () => ipcRenderer.invoke('driver:pickInstaller'),
  cleanInstall: (opts) => ipcRenderer.invoke('driver:cleanInstall', opts),
  pauseInstall: () => ipcRenderer.invoke('driver:pauseInstall'),
  resumeInstall: () => ipcRenderer.invoke('driver:resumeInstall'),
  discardInstall: () => ipcRenderer.invoke('driver:discardInstall'),
  getInstallState: () => ipcRenderer.invoke('driver:getInstallState'),
  onInstallProgress: (cb) => {
    const listener = (_event, data) => cb(data || {});
    ipcRenderer.on('driver:installProgress', listener);
    return () => ipcRenderer.removeListener('driver:installProgress', listener);
  },
  launchDdu: () => ipcRenderer.invoke('tools:launchDdu'),
  applyPreset: (key) => ipcRenderer.invoke('npi:applyPreset', key),
  importCustomNip: () => ipcRenderer.invoke('npi:importCustom'),
  applyFilter: (params) => ipcRenderer.invoke('filter:apply', params),
  resetFilter: () => ipcRenderer.invoke('filter:reset'),
  getFilterPresets: () => ipcRenderer.invoke('filter:getPresets'),
  saveFilterPreset: (preset) => ipcRenderer.invoke('filter:savePreset', preset),
  deleteFilterPreset: (id) => ipcRenderer.invoke('filter:deletePreset', id),
  importFilterText: (text) => ipcRenderer.invoke('filter:importPresetText', text),
  importFilterFile: () => ipcRenderer.invoke('filter:importPresetFile'),
  getOptState: () => ipcRenderer.invoke('optimize:getState'),
  applyOptimize: (selection) => ipcRenderer.invoke('optimize:apply', selection),
  applySlimSystem: () => ipcRenderer.invoke('optimize:applySlim'),
  restoreSlimSystem: () => ipcRenderer.invoke('optimize:restoreSlim'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  openPath: (p) => ipcRenderer.invoke('app:openPath', p),
  uninstallApp: () => ipcRenderer.invoke('app:uninstall'),
  copyText: (text) => ipcRenderer.invoke('app:copyText', text),
  saveFeedback: (payload) => ipcRenderer.invoke('app:saveFeedback', payload),
  getDownloads: () => ipcRenderer.invoke('app:getDownloads'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  chooseUpdateDir: () => ipcRenderer.invoke('settings:chooseUpdateDir'),
  checkUpdate: (url) => ipcRenderer.invoke('app:checkUpdate', url),
  downloadUpdate: (opts) => ipcRenderer.invoke('app:downloadUpdate', opts),
  cancelUpdateDownload: () => ipcRenderer.invoke('app:cancelUpdate'),
  installUpdate: (zipPath) => ipcRenderer.invoke('app:installUpdate', zipPath),
  onUpdateProgress: (cb) => {
    const listener = (_event, data) => cb(data || {});
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  },
  onOpenSettings: (cb) => {
    const listener = (_event, data) => cb(data || {});
    ipcRenderer.on('app:openSettings', listener);
    return () => ipcRenderer.removeListener('app:openSettings', listener);
  },
  onDownloadProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('driver:progress', listener);
    return () => ipcRenderer.removeListener('driver:progress', listener);
  },
  onWindowState: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  }
});