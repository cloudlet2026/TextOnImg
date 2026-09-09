# TextOnImg

在图片上添加**普通文字**与 **LaTeX 数学公式**的 Windows 桌面工具，支持字体/样式自定义、
文字框拖拽编辑、画布缩放平移、多格式全分辨率导出。基于 Electron 构建，完全离线可用。

## 技术栈

| 能力 | 技术实现 |
|---|---|
| 应用框架 / GUI | Electron 33（主进程 + 渲染进程，contextIsolation 隔离） |
| 图像绘制与合成 | Canvas 2D + OffscreenCanvas |
| LaTeX 公式 | MathJax tex-svg（**纯矢量 SVG**，无损缩放） |
| 输入 TIFF 解码 | UTIF（纯 JS） |
| 输出 PNG / JPEG | Canvas 原生编码 |
| 输出 BMP / TIFF | `src/image-encoders.js` 纯 JS 编码器（24bit BMP / 未压缩 TIFF） |
| 系统字体 | 主进程直接解析 TTF/OTF/TTC 的 `name` 表 |
| 自定义字体 | `FontFace` 动态加载 |
| 打包发布 | electron-builder（NSIS 安装版 / portable 单文件版） |

## 运行

```bash
npm install        # 安装依赖（electron / mathjax-full / utif）
npm start          # 启动应用
```

## 打包为 exe

```bash
npm run dist:installer   # NSIS 安装版 -> dist\TextOnImg-Setup-版本号.exe
npm run dist:portable    # 单文件绿色版 -> dist\TextOnImg-portable.exe
```

- **安装版**：简体中文安装向导，可选安装目录，自动创建桌面与开始菜单快捷方式，自带卸载程序；当前用户级安装，无需管理员权限。
- **绿色版**：单个 exe，双击即用，可直接拷贝到其他 Windows 电脑运行。

## 功能清单

- **图片加载**：JPG / JPEG / PNG / BMP / TIFF（TIFF 由 UTIF 解码）
- **两类内容**：普通文字、LaTeX 公式（单选切换，占位提示同步变化）
- **字体设置**：系统字体下拉（自动枚举，含中文字体显示名）、加载外部 TTF/OTF/TTC、
  字号 8–200、粗体 / 斜体
- **文本框样式**：背景颜色 + 不透明度（0–255）、边框颜色、边框宽度 0–10
- **画布交互**：
  - 左键拖动文字框（自动限制在图片范围内）
  - 鼠标中键拖动平移；`Ctrl + 滚轮` 以光标为锚点缩放（0.2×–8×）
  - `Ctrl + =/-` 缩放、`Ctrl + 0` 重置视图
  - 右键文字框 → 编辑属性 / 删除；单击选中（蓝色虚线框）
- **编辑对话框**：修改已有文字框的内容、字体、字号、粗斜体、背景/边框
- **输出设置**：PNG / JPEG / BMP / TIFF；JPEG 压缩质量 1–100；无扩展名自动补全
- **导出**：始终在**原始分辨率**上重新逐框绘制后编码（不导出缩放预览图）

## 目录结构

```
TextOnImg-Electron/
├── package.json           # 依赖、启动脚本、electron-builder 配置
├── main.js                # 主进程：窗口、菜单、文件对话框、字体枚举/读取、文件写入
├── preload.js             # 安全桥（contextBridge 暴露 window.api）
├── assets/
│   └── logo.ico
└── src/
    ├── index.html         # 界面结构（左 320px 控制面板 + 右侧画布）
    ├── styles.css         # 界面样式
    ├── renderer.js        # 渲染层主逻辑：状态、控件、解码、增删改、导出
    ├── canvas-engine.js   # 画布引擎：视图变换、命中拖拽、绘制、离屏导出
    ├── latex.js           # MathJax TeX -> 纯矢量 SVG -> Image
    └── image-encoders.js  # BMP / TIFF 纯 JS 编码器
```

## 架构与关键设计说明

1. **安全模型**：`contextIsolation: true`、`nodeIntegration: false`，渲染层只通过 `preload.js`
   暴露的 `window.api` 与主进程通信；页面带 CSP，不加载任何远程资源，完全离线可用。
2. **坐标系**：文字框位置/尺寸始终保存在「原始图像像素坐标系」下，显示时通过
   `适配缩放 × 用户缩放` 变换到屏幕；导出时按 1:1 离屏渲染，保证与原图同分辨率。
3. **为什么公式用 MathJax 而不是 KaTeX**：KaTeX 输出 HTML，需经 SVG `foreignObject`
   光栅化，而 Chromium 会把含 `foreignObject` 的 SVG 绘制过的画布标记为 cross-origin
   tainted，导致无法 `getImageData`/导出；MathJax 的 SVG 输出字形即路径（无 foreignObject），
   绘制后画布保持 clean，可正常导出，且矢量缩放无损。
4. **BMP/TIFF 编码**：浏览器原生只支持 PNG/JPEG 编码，因此自行实现了 24bit、4 字节行对齐的
   BMP 编码器与未压缩 RGB（单 strip、Little-Endian IFD）TIFF 编码器；无 alpha 格式统一按白底
   合成。

## 快捷键

| 快捷键 | 作用 |
|---|---|
| `Ctrl + O` | 加载图片 |
| `Ctrl + S` | 保存图片 |
| `Ctrl + 滚轮` | 以光标为中心缩放 |
| `Ctrl + =` / `Ctrl + -` | 放大 / 缩小 |
| `Ctrl + 0` | 重置视图 |
| 鼠标中键拖动 | 平移画布 |
