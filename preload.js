// preload：通过 contextBridge 向渲染层暴露最小化、类型明确的 IPC 接口
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 打开图片文件，返回 { name, ext, buffer: Uint8Array } | null
  openImage: () => ipcRenderer.invoke('dialog:openImage'),

  // 选择保存路径（format: png/jpeg/bmp/tiff）
  askSavePath: (format) => ipcRenderer.invoke('dialog:savePath', format),

  // 将编码后的字节写入目标路径
  writeBuffer: (targetPath, data) => ipcRenderer.invoke('file:writeBuffer', targetPath, data),

  // 枚举系统字体 [{ family, zh }]
  listFonts: () => ipcRenderer.invoke('fonts:list'),

  // 打开自定义字体文件 { family, buffer: Uint8Array } | null
  openFontFile: () => ipcRenderer.invoke('font:openFile'),

  // 菜单事件
  onMenu: (channel, cb) => {
    const allowed = ['menu:open-image', 'menu:save-image', 'menu:zoom-in', 'menu:zoom-out', 'menu:zoom-reset'];
    if (!allowed.includes(channel)) return;
    const listener = () => cb();
    ipcRenderer.on(channel, listener);
  }
});
