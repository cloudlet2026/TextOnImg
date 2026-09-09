// TextOnImg 渲染层主逻辑：状态管理、控件绑定、图片解码、文字框增删改、导出
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /* ------------------------------ 全局状态 ------------------------------ */
  const state = {
    baseImg: null,
    baseName: '',
    natW: 0,
    natH: 0,
    boxes: [],
    nextId: 1,
    loadedFonts: new Map(),   // 自定义 TTF family -> FontFace
    editingBox: null
  };

  let engine = null;

  /* ------------------------------ 工具函数 ------------------------------ */
  function hexToRgb(hex) {
    const v = hex.replace('#', '');
    return { r: parseInt(v.slice(0, 2), 16), g: parseInt(v.slice(2, 4), 16), b: parseInt(v.slice(4, 6), 16) };
  }
  function rgbToHex({ r, g, b }) {
    const h = (n) => n.toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  }
  function toast(msg, ms = 2200) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add('hidden'), ms);
  }

  // 从主面板读取当前样式
  function readPanelStyle() {
    return {
      isLatex: document.querySelector('input[name="text-type"]:checked').value === 'latex',
      fontFamily: $('font-family').value || 'Microsoft YaHei',
      fontSize: clampInt($('font-size').value, 8, 200, 24),
      bold: $('font-bold').checked,
      italic: $('font-italic').checked,
      bgColor: { ...hexToRgb($('bg-color').value), a: clampInt($('bg-alpha').value, 0, 255, 0) },
      borderColor: hexToRgb($('border-color').value),
      borderWidth: clampInt($('border-width').value, 0, 10, 0)
    };
  }
  function clampInt(v, min, max, dft) {
    const n = parseInt(v, 10);
    if (isNaN(n)) return dft;
    return Math.max(min, Math.min(max, n));
  }

  function updateHud() {
    const hud = $('view-hud');
    if (!state.baseImg) { hud.classList.add('hidden'); return; }
    hud.classList.remove('hidden');
    const vi = engine.viewInfo();
    hud.textContent = `${state.baseName}  |  ${state.natW}×${state.natH}  |  视图 ${vi.scalePct}%  |  文字框 ${state.boxes.length}`;
  }

  /* ------------------------------ 图片解码 ------------------------------ */
  async function decodeImage(buffer, ext) {
    if (ext === 'tif' || ext === 'tiff') {
      // Chromium 不支持 TIFF，使用 UTIF 解码（支持未压缩/LZW 等常见 TIFF）
      const ifds = UTIF.decode(buffer);
      UTIF.decodeImage(buffer, ifds[0]);
      const imgData = UTIF.toImageData(ifds[0]);
      const c = document.createElement('canvas');
      c.width = imgData.width; c.height = imgData.height;
      c.getContext('2d').putImageData(imgData, 0, 0);
      return await createImageBitmap(c);
    }
    const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', bmp: 'image/bmp' }[ext] || 'image/png';
    const blob = new Blob([buffer], { type: mime });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('图片解码失败'));
        im.src = url;
      });
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
  }

  async function loadImage() {
    const picked = await window.api.openImage();
    if (!picked) return;
    try {
      const img = await decodeImage(picked.buffer, picked.ext);
      state.baseImg = img;
      state.baseName = picked.name;
      state.natW = img.naturalWidth || img.width;
      state.natH = img.naturalHeight || img.height;
      state.boxes = [];
      engine.setBaseImage(img, state.natW, state.natH);
      engine.setBoxes(state.boxes);
      $('empty-tip').classList.add('hidden');
      $('image-info').textContent = `${state.baseName} (${state.natW}×${state.natH})`;
      updateHud();
    } catch (err) {
      toast('图片加载失败：' + err.message, 3500);
    }
  }

  /* ------------------------------ 字体 ------------------------------ */
  async function populateFonts() {
    let fonts = [];
    try { fonts = await window.api.listFonts(); } catch (_) { fonts = []; }
    const selects = [$('font-family'), $('edit-font-family')];
    selects.forEach(sel => { sel.innerHTML = ''; });
    fonts.forEach(({ family, zh }) => {
      const label = zh ? `${zh} / ${family}` : family;
      selects.forEach(sel => {
        const opt = document.createElement('option');
        opt.value = family;
        opt.textContent = label;
        sel.appendChild(opt);
      });
    });
    const prefer = ['Microsoft YaHei UI', 'Microsoft YaHei', 'SimHei', 'Arial'];
    const chosen = prefer.find(f => fonts.some(x => x.family === f)) || (fonts[0] && fonts[0].family);
    if (chosen) selects.forEach(sel => (sel.value = chosen));
  }

  async function loadCustomFont(targetSelect) {
    const picked = await window.api.openFontFile();
    if (!picked) return;
    try {
      // 复制一份 ArrayBuffer，避免被 FontFace 转存后影响其它用途
      const copy = picked.buffer.slice(0);
      const face = new FontFace(picked.family, copy);
      await face.load();
      document.fonts.add(face);
      state.loadedFonts.set(picked.family, face);

      [$('font-family'), $('edit-font-family')].forEach(sel => {
        if (![...sel.options].some(o => o.value === picked.family)) {
          const opt = document.createElement('option');
          opt.value = picked.family;
          opt.textContent = picked.family + ' (自定义)';
          sel.appendChild(opt);
        }
      });
      if (targetSelect) targetSelect.value = picked.family;
      toast(`已加载字体：${picked.family}`);
    } catch (err) {
      toast('字体加载失败：' + err.message, 3500);
    }
  }

  /* ------------------------------ 文字框增删改 ------------------------------ */
  async function addTextBox() {
    if (!state.baseImg) { toast('请先加载图片'); return; }
    const text = $('text-input').value;
    if (!text.trim()) { toast('请输入文字内容'); return; }
    const st = readPanelStyle();

    const box = {
      id: state.nextId++,
      text,
      x: 50, y: 50,
      width: 0, height: 0,
      selected: true,
      isLatex: st.isLatex,
      fontFamily: st.fontFamily,
      fontSize: st.fontSize,
      bold: st.bold, italic: st.italic,
      bgColor: st.bgColor, borderColor: st.borderColor, borderWidth: st.borderWidth,
      _img: null
    };
    state.boxes.forEach(b => (b.selected = false));
    state.boxes.push(box);
    engine.setBoxes(state.boxes);
    try {
      await engine.prepareBox(box);
      engine.render();
      updateHud();
    } catch (err) {
      toast('文字框渲染失败：' + err.message, 3500);
    }
  }

  function clearBoxes() {
    if (!state.boxes.length) return;
    state.boxes = [];
    engine.setBoxes(state.boxes);
    engine.render();
    updateHud();
  }

  function deleteBox(box) {
    state.boxes = state.boxes.filter(b => b.id !== box.id);
    engine.setBoxes(state.boxes);
    engine.render();
    updateHud();
  }

  /* ------------------------------ 编辑对话框 ------------------------------ */
  function openEdit(box) {
    state.editingBox = box;
    $('edit-text').value = box.text;
    $('edit-font-family').value = box.fontFamily;
    $('edit-font-size').value = box.fontSize;
    $('edit-bold').checked = box.bold;
    $('edit-italic').checked = box.italic;
    $('edit-bg-color').value = rgbToHex(box.bgColor);
    $('edit-bg-alpha').value = box.bgColor.a;
    $('edit-bg-alpha-val').textContent = box.bgColor.a;
    $('edit-border-color').value = rgbToHex(box.borderColor);
    $('edit-border-width').value = box.borderWidth;
    $('edit-modal').classList.remove('hidden');
  }
  function closeEdit() {
    state.editingBox = null;
    $('edit-modal').classList.add('hidden');
  }
  async function confirmEdit() {
    const box = state.editingBox;
    if (!box) return;
    box.text = $('edit-text').value;
    box.fontFamily = $('edit-font-family').value;
    box.fontSize = clampInt($('edit-font-size').value, 8, 200, 24);
    box.bold = $('edit-bold').checked;
    box.italic = $('edit-italic').checked;
    box.bgColor = { ...hexToRgb($('edit-bg-color').value), a: clampInt($('edit-bg-alpha').value, 0, 255, 0) };
    box.borderColor = hexToRgb($('edit-border-color').value);
    box.borderWidth = clampInt($('edit-border-width').value, 0, 10, 0);
    box._img = null;
    await engine.prepareBox(box);
    engine.render();
    updateHud();
    closeEdit();
  }

  /* ------------------------------ 右键菜单 ------------------------------ */
  function bindContextMenu() {
    const menu = $('ctx-menu');
    engine.cb.onContext = (box, cx, cy) => {
      menu.style.left = Math.min(cx, window.innerWidth - 140) + 'px';
      menu.style.top = Math.min(cy, window.innerHeight - 90) + 'px';
      menu.classList.remove('hidden');
      menu._box = box;
    };
    document.addEventListener('mousedown', (e) => {
      if (!menu.contains(e.target)) menu.classList.add('hidden');
    });
    menu.addEventListener('click', (e) => {
      const action = e.target.dataset.action;
      const box = menu._box;
      menu.classList.add('hidden');
      if (!box) return;
      if (action === 'edit') openEdit(box);
      else if (action === 'delete') deleteBox(box);
    });
  }

  /* ------------------------------ 导出 ------------------------------ */
  function canvasToUint8(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('编码失败'));
        blob.arrayBuffer().then(ab => resolve(new Uint8Array(ab))).catch(reject);
      }, type, quality);
    });
  }

  // JPEG 无 alpha：先铺白底（与 PIL RGBA->RGB 视觉一致）
  function flattenCanvasOnWhite(srcCanvas) {
    const c = document.createElement('canvas');
    c.width = srcCanvas.width; c.height = srcCanvas.height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(srcCanvas, 0, 0);
    return c;
  }

  async function saveImage() {
    if (!state.baseImg) { toast('请先加载图片'); return; }
    const format = $('out-format').value.toLowerCase();
    const quality = clampInt($('out-quality').value, 1, 100, 100);

    const targetPath = await window.api.askSavePath(format);
    if (!targetPath) return;

    try {
      const off = engine.renderToOffscreen();
      let bytes;
      if (format === 'png') {
        bytes = await canvasToUint8(off, 'image/png');
      } else if (format === 'jpeg') {
        bytes = await canvasToUint8(flattenCanvasOnWhite(off), 'image/jpeg', quality / 100);
      } else if (format === 'bmp') {
        const ctx = off.getContext('2d');
        const imgData = ctx.getImageData(0, 0, off.width, off.height);
        bytes = window.ToiEncoders.encodeBMP(imgData);
      } else if (format === 'tiff') {
        const ctx = off.getContext('2d');
        const imgData = ctx.getImageData(0, 0, off.width, off.height);
        bytes = window.ToiEncoders.encodeTIFF(imgData);
      } else {
        return toast('未知格式');
      }
      const res = await window.api.writeBuffer(targetPath, bytes);
      toast(`已保存 (${(res.bytes / 1024).toFixed(1)} KB)：${res.path}`, 4000);
    } catch (err) {
      toast('保存失败：' + err.message, 4000);
    }
  }

  /* ------------------------------ 初始化与绑定 ------------------------------ */
  function bindStatic() {
    $('btn-load').addEventListener('click', loadImage);
    $('btn-save').addEventListener('click', saveImage);
    $('btn-add').addEventListener('click', addTextBox);
    $('btn-clear').addEventListener('click', clearBoxes);
    $('btn-load-font').addEventListener('click', () => loadCustomFont($('font-family')));
    $('edit-load-font').addEventListener('click', () => loadCustomFont($('edit-font-family')));

    // 模式切换：更新提示语（对齐 toggle_text_type）
    document.querySelectorAll('input[name="text-type"]').forEach(r => {
      r.addEventListener('change', () => {
        const isLatex = document.querySelector('input[name="text-type"]:checked').value === 'latex';
        $('text-input').placeholder = isLatex ? '输入LaTeX公式，例如: \\frac{1}{2}' : '输入要添加的文字...';
      });
    });

    // alpha 数值联动
    $('bg-alpha').addEventListener('input', (e) => ($('bg-alpha-val').textContent = e.target.value));
    $('edit-bg-alpha').addEventListener('input', (e) => ($('edit-bg-alpha-val').textContent = e.target.value));

    // 编辑对话框
    $('edit-ok').addEventListener('click', confirmEdit);
    $('edit-cancel').addEventListener('click', closeEdit);
    $('edit-modal').addEventListener('mousedown', (e) => { if (e.target.id === 'edit-modal') closeEdit(); });

    // 键盘：Ctrl + 加号/减号/0 控制画布缩放
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); engine.zoomIn(); updateHud(); }
      else if (e.ctrlKey && (e.key === '-' || e.key === '_')) { e.preventDefault(); engine.zoomOut(); updateHud(); }
      else if (e.ctrlKey && e.key === '0') { e.preventDefault(); engine.resetView(); updateHud(); }
      else if (e.key === 'Escape') { closeEdit(); $('ctx-menu').classList.add('hidden'); }
    });

    // 主进程菜单
    window.api.onMenu('menu:open-image', loadImage);
    window.api.onMenu('menu:save-image', saveImage);
    window.api.onMenu('menu:zoom-in', () => { engine.zoomIn(); updateHud(); });
    window.api.onMenu('menu:zoom-out', () => { engine.zoomOut(); updateHud(); });
    window.api.onMenu('menu:zoom-reset', () => { engine.resetView(); updateHud(); });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    engine = new window.ToiCanvasEngine($('stage'), {
      onViewChange: updateHud,
      onSelect: () => {},
      onContext: () => {}
    });
    bindStatic();
    bindContextMenu();
    await populateFonts();
  });
})();
