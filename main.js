// TextOnImg Electron 主进程
// 职责：创建窗口、原生文件对话框、系统字体枚举、自定义字体读取、图片文件写入
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

let mainWindow = null;
let ipcRegistered = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 900,
    minHeight: 640,
    title: 'TextOnImg - 图片文字添加工具',
    backgroundColor: '#f3f3f3',
    icon: path.join(__dirname, 'assets', 'logo.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // 外部链接用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
}

// 极简应用菜单（保留复制/粘贴/缩放快捷键，页面内自行处理 Ctrl+滚轮）
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '加载图片', accelerator: 'Ctrl+O', click: () => mainWindow && mainWindow.webContents.send('menu:open-image') },
        { label: '保存图片', accelerator: 'Ctrl+S', click: () => mainWindow && mainWindow.webContents.send('menu:save-image') },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '放大', accelerator: 'Ctrl+=', click: () => mainWindow && mainWindow.webContents.send('menu:zoom-in') },
        { label: '缩小', accelerator: 'Ctrl+-', click: () => mainWindow && mainWindow.webContents.send('menu:zoom-out') },
        { label: '重置视图', accelerator: 'Ctrl+0', click: () => mainWindow && mainWindow.webContents.send('menu:zoom-reset') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { role: 'resetZoom', label: '重置缩放(界面)' },
        { role: 'zoomIn', label: '界面放大' },
        { role: 'zoomOut', label: '界面缩小' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 仅在作为应用入口（electron .）时创建窗口；被测试脚本 require 时只注册 IPC，不建窗
if (require.main === module) {
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

module.exports = { parseFontNames };

/* ------------------------- 原生文件对话框与读写 ------------------------- */

const IMAGE_OPEN_FILTERS = [
  { name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'tif', 'tiff'] },
  { name: '所有文件', extensions: ['*'] }
];

// 打开图片：返回 Uint8Array 与文件名（渲染端自行解码，TIFF 由渲染端 UTIF 解码）
ipcMain.handle('dialog:openImage', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择图片',
    properties: ['openFile'],
    filters: IMAGE_OPEN_FILTERS
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const buffer = await fs.promises.readFile(filePath);
  return {
    name: path.basename(filePath),
    ext: path.extname(filePath).slice(1).toLowerCase(),
    buffer: new Uint8Array(buffer)
  };
});

// 保存对话框：返回目标路径（编码在渲染端完成后再 writeFile）
ipcMain.handle('dialog:savePath', async (_evt, format) => {
  const fmt = (format || 'png').toLowerCase();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '保存图片',
    filters: [{ name: '图片文件', extensions: [fmt] }],
    defaultPath: `textonimg-output.${fmt}`
  });
  if (result.canceled || !result.filePath) return null;
  let target = result.filePath;
  if (!path.extname(target)) target += `.${fmt}`;
  return target;
});

// 写入编码后的图片字节
ipcMain.handle('file:writeBuffer', async (_evt, targetPath, data) => {
  const buf = Buffer.from(data);
  await fs.promises.writeFile(targetPath, buf);
  return { ok: true, bytes: buf.length, path: targetPath };
});

/* ------------------------------ 字体处理 ------------------------------ */

// 解析 TTF/OTF/TTC 的 name 表，返回字体族名集合
function parseFontNames(buf) {
  const names = new Set();
  try {
    // TTC: 'ttcf' 头，含多个字体偏移；单字体直接是 offset table
    let offsets = [0];
    if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'ttcf') {
      const numFonts = buf.readUInt32BE(8);
      offsets = [];
      for (let i = 0; i < Math.min(numFonts, 8); i++) {
        offsets.push(buf.readUInt32BE(12 + i * 4));
      }
    }

    for (const base of offsets) {
      if (base + 12 > buf.length) continue;
      const numTables = buf.readUInt16BE(base + 4);
      let nameOff = -1;
      let nameLen = 0;
      for (let t = 0; t < numTables; t++) {
        const rec = base + 12 + t * 16;
        if (rec + 16 > buf.length) break;
        const tag = buf.toString('ascii', rec, rec + 4);
        if (tag === 'name') {
          nameOff = buf.readUInt32BE(rec + 8);
          nameLen = buf.readUInt32BE(rec + 12);
          break;
        }
      }
      if (nameOff < 0) continue;
      const tableStart = base + nameOff;
      const tableEnd = Math.min(buf.length, tableStart + nameLen);
      if (tableStart + 6 > tableEnd) continue;

      const count = buf.readUInt16BE(tableStart + 2);
      const stringOffset = buf.readUInt16BE(tableStart + 4);
      const storageStart = tableStart + stringOffset;

      for (let r = 0; r < count; r++) {
        const recPos = tableStart + 6 + r * 12;
        if (recPos + 12 > tableEnd) break;
        const platformID = buf.readUInt16BE(recPos);
        const encodingID = buf.readUInt16BE(recPos + 2);
        const languageID = buf.readUInt16BE(recPos + 6);
        const nameID = buf.readUInt16BE(recPos + 8);
        const strLen = buf.readUInt16BE(recPos + 10);
        const strOff = buf.readUInt16BE(recPos + 12);
        // nameID 1 = Font Family, 16 = Typographic Family
        if (nameID !== 1 && nameID !== 16) continue;
        const rawStart = storageStart + strOff;
        const rawEnd = rawStart + strLen;
        if (rawEnd > tableEnd) continue;
        let s = '';
        // Windows 平台字体名通常为 UTF-16BE；Mac(platform 1) 为 ASCII
        if (platformID === 3 || (platformID === 0)) {
          for (let i = rawStart; i + 1 < rawEnd; i += 2) {
            const code = buf.readUInt16BE(i);
            s += String.fromCharCode(code);
          }
        } else {
          s = buf.toString('latin1', rawStart, rawEnd);
        }
        s = s.replace(/\0+$/, '').trim();
        // 只要英文(0x409)与简体中文(0x804)，以及任意非局部化名
        if (s && (languageID === 0x409 || languageID === 0x804 || languageID === 0)) {
          names.add(s);
        }
      }
    }
  } catch (_) {
    /* 单个字体解析失败不影响整体 */
  }
  return [...names];
}

// 常见字体兜底清单（即便文件解析失败也可被 Chromium 直接匹配）
const FALLBACK_FONTS = [
  'Microsoft YaHei', 'Microsoft YaHei UI', 'SimSun', 'SimHei', 'KaiTi', 'FangSong',
  'DengXian', 'NSimSun', 'LiSu', 'YouYuan', 'Arial', 'Calibri', 'Cambria',
  'Times New Roman', 'Courier New', 'Consolas', 'Segoe UI', 'Tahoma', 'Verdana',
  'Georgia', 'Comic Sans MS', 'Trebuchet MS', 'DejaVu Sans'
];

ipcMain.handle('fonts:list', async () => {
  const dirs = [];
  const windir = process.env.WINDIR || 'C:\\Windows';
  dirs.push(path.join(windir, 'Fonts'));
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
  }

  const familySet = new Set(FALLBACK_FONTS);
  const displayMap = new Map(); // family -> 中文名（若有）

  for (const dir of dirs) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const f of files) {
      const ext = path.extname(f).toLowerCase();
      if (ext !== '.ttf' && ext !== '.otf' && ext !== '.ttc') continue;
      try {
        const buf = fs.readFileSync(path.join(dir, f));
        const names = parseFontNames(buf);
        // 英文名优先作为 family（Chromium 匹配稳定），中文名作为显示别名
        let en = null;
        let zh = null;
        for (const n of names) {
          if (/[\u4e00-\u9fff]/.test(n)) zh = n;
          else if (!en) en = n;
        }
        const family = en || zh;
        if (!family) continue;
        familySet.add(family);
        if (zh && zh !== family) displayMap.set(family, zh);
      } catch (_) {
        /* ignore */
      }
    }
  }

  const list = [...familySet].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return list.map((family) => ({ family, zh: displayMap.get(family) || '' }));
});

// 打开用户自定义字体文件，返回字节与解析出的族名
ipcMain.handle('font:openFile', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择字体文件',
    properties: ['openFile'],
    filters: [{ name: '字体文件', extensions: ['ttf', 'otf', 'ttc'] }]
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const buf = await fs.promises.readFile(filePath);
  const names = parseFontNames(buf);
  const family = names.find((n) => !/[\u4e00-\u9fff]/.test(n)) || names[0] || path.basename(filePath);
  return { family, buffer: new Uint8Array(buf) };
});
