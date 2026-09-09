// 画布引擎：底图显示、视图变换(适配/缩放/平移)、文字框测量与绘制、
// 命中拖拽、以及面向导出的全分辨率离屏渲染。
(function () {
  'use strict';

  const MIN_ZOOM = 0.2;
  const MAX_ZOOM = 8.0;
  const FIT_MAX = 600;          // 与原版一致：预览底图最长边限制 600
  const SELECT_COLOR = 'rgb(0,120,215)';

  // 离屏测量上下文（用于普通文字尺寸测量，始终在“原图坐标系”下度量）
  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');

  function fontString(box) {
    const style = box.italic ? 'italic ' : '';
    const weight = box.bold ? '700 ' : '400 ';
    return `${style}${weight}${box.fontSize}px "${box.fontFamily}", "Microsoft YaHei", sans-serif`;
  }

  function lineHeightOf(fontSize) {
    return Math.round(fontSize * 1.2);
  }

  class CanvasEngine {
    constructor(canvas, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cb = callbacks;

      this.baseImg = null;
      this.natW = 0;
      this.natH = 0;
      this.boxes = [];

      this.fitScale = 1;       // 对应原 display_scale（适配 600）
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;

      this.draggingBox = null;
      this.dragOffX = 0;
      this.dragOffY = 0;
      this.panning = false;
      this.lastPanX = 0;
      this.lastPanY = 0;

      this._bindEvents();
      this._resizeObserver = new ResizeObserver(() => this.render());
      this._resizeObserver.observe(canvas.parentElement);
    }

    setBaseImage(img, w, h) {
      this.baseImg = img;
      this.natW = w;
      this.natH = h;
      this.zoom = 1;
      this.panX = this.panY = 0;
      // 复刻 update_preview：最长边超过 600 时等比缩小
      this.fitScale = (w > FIT_MAX || h > FIT_MAX)
        ? Math.min(FIT_MAX / w, FIT_MAX / h)
        : 1;
      this.render();
    }

    clearBase() {
      this.baseImg = null;
      this.boxes = [];
      this.render();
    }

    resetView() {
      this.zoom = 1;
      this.panX = this.panY = 0;
      this.render();
    }

    setBoxes(boxes) { this.boxes = boxes; }

    /* --------------------------- 文字框准备与测量 --------------------------- */

    // 计算/填充文字框在原图坐标系下的宽高；LaTeX 异步取得渲染图像
    async prepareBox(box) {
      if (box.isLatex) {
        const r = await window.ToiLatex.renderLatex(box.text, box.fontSize, {
          bold: box.bold, italic: box.italic, family: box.fontFamily
        });
        box._img = r.img;
        box.width = r.w;
        box.height = r.h;
      } else {
        const m = this.measurePlain(box);
        box.width = m.width;
        box.height = m.height;
      }
      return box;
    }

    measurePlain(box) {
      measureCtx.font = fontString(box);
      const lines = String(box.text).split('\n');
      let maxW = 0;
      for (const line of lines) {
        maxW = Math.max(maxW, measureCtx.measureText(line).width);
      }
      return { width: Math.ceil(maxW), height: lineHeightOf(box.fontSize) * lines.length };
    }

    /* ------------------------------ 坐标变换 ------------------------------ */

    // 图像在画布（CSS 像素）中的矩形
    imageRect() {
      const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
      const s = this.fitScale * this.zoom;
      const w = Math.max(1, Math.round(this.natW * s));
      const h = Math.max(1, Math.round(this.natH * s));
      return { x: Math.round((cw - w) / 2) + this.panX, y: Math.round((ch - h) / 2) + this.panY, w, h, s };
    }

    _toImageCoords(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect();
      const rect = this.imageRect();
      return {
        x: (clientX - r.left - rect.x) / rect.s,
        y: (clientY - r.top - rect.y) / rect.s
      };
    }

    hitTest(clientX, clientY) {
      if (!this.baseImg) return null;
      const p = this._toImageCoords(clientX, clientY);
      for (let i = this.boxes.length - 1; i >= 0; i--) {
        const b = this.boxes[i];
        if (p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) return b;
      }
      return null;
    }

    /* ------------------------------ 缩放 ------------------------------ */

    zoomAt(factor, clientX, clientY) {
      if (!this.baseImg) return;
      const r = this.canvas.getBoundingClientRect();
      const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
      const ax = clientX == null ? cw / 2 : clientX - r.left;
      const ay = clientY == null ? ch / 2 : clientY - r.top;

      const oldZoom = this.zoom;
      const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldZoom * factor));
      if (Math.abs(newZoom - oldZoom) < 1e-6) return;

      const sOld = this.fitScale * oldZoom;
      const oldRectX = (cw - this.natW * sOld) / 2 + this.panX;
      const oldRectY = (ch - this.natH * sOld) / 2 + this.panY;
      const relX = (ax - oldRectX) / sOld;
      const relY = (ay - oldRectY) / sOld;

      this.zoom = newZoom;
      const sNew = this.fitScale * newZoom;
      const centerX = (cw - this.natW * sNew) / 2;
      const centerY = (ch - this.natH * sNew) / 2;
      this.panX = Math.round(ax - relX * sNew - centerX);
      this.panY = Math.round(ay - relY * sNew - centerY);
      this.render();
      this.cb.onViewChange && this.cb.onViewChange(this.viewInfo());
    }

    zoomIn() { this.zoomAt(1.1); }
    zoomOut() { this.zoomAt(1 / 1.1); }

    viewInfo() {
      return { zoom: this.zoom, scalePct: Math.round(this.fitScale * this.zoom * 100) };
    }

    /* ------------------------------ 绘制 ------------------------------ */

    _syncDpr() {
      const dpr = window.devicePixelRatio || 1;
      const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }

    render() {
      const { w, h } = this._syncDpr();
      const ctx = this.ctx;
      ctx.clearRect(0, 0, w, h);
      if (!this.baseImg) return;

      const rect = this.imageRect();
      ctx.save();
      ctx.translate(rect.x, rect.y);
      ctx.scale(rect.s, rect.s);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.baseImg, 0, 0, this.natW, this.natH);

      for (const box of this.boxes) this.drawBox(ctx, box, rect.s);
      ctx.restore();
    }

    // 在“原图坐标系”下绘制单个文字框（屏幕与离屏导出共用）
    drawBox(ctx, box, screenScale) {
      const x = Math.round(box.x), y = Math.round(box.y);
      const w = Math.round(box.width), h = Math.round(box.height);

      // 背景（带透明度）
      const bg = box.bgColor; // {r,g,b,a}
      if (bg && bg.a > 0) {
        ctx.fillStyle = `rgba(${bg.r},${bg.g},${bg.b},${bg.a / 255})`;
        ctx.fillRect(x, y, w + 1, h + 1);
      }
      // 边框
      if (box.borderWidth > 0) {
        const bc = box.borderColor;
        ctx.strokeStyle = `rgb(${bc.r},${bc.g},${bc.b})`;
        ctx.lineWidth = box.borderWidth;
        const inset = box.borderWidth / 2;
        ctx.strokeRect(x + inset, y + inset, Math.max(1, w - box.borderWidth + 1), Math.max(1, h - box.borderWidth + 1));
      }

      // 文字 / 公式
      if (box.isLatex) {
        if (box._img) ctx.drawImage(box._img, x, y, box.width, box.height);
      } else {
        this.drawPlainText(ctx, box, x, y);
      }

      // 选中虚线框（屏幕显示时线宽恒定 2px）
      if (box.selected && screenScale) {
        ctx.save();
        ctx.lineWidth = 2 / screenScale;
        ctx.setLineDash([4 / screenScale, 3 / screenScale]);
        ctx.strokeStyle = SELECT_COLOR;
        ctx.strokeRect(x, y, w, h);
        ctx.restore();
      }
    }

    drawPlainText(ctx, box, x, y) {
      ctx.save();
      ctx.font = fontString(box);
      ctx.fillStyle = '#000000';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      const lh = lineHeightOf(box.fontSize);
      const lines = String(box.text).split('\n');
      lines.forEach((line, i) => {
        ctx.fillText(line, x, y + i * lh);
      });
      ctx.restore();
    }

    // 全分辨率离屏渲染（导出）：输出与原图同尺寸的 canvas
    renderToOffscreen() {
      const off = document.createElement('canvas');
      off.width = this.natW;
      off.height = this.natH;
      const ctx = off.getContext('2d');
      ctx.drawImage(this.baseImg, 0, 0, this.natW, this.natH);
      for (const box of this.boxes) this.drawBox(ctx, box, 0); // 0 = 不画选中框
      return off;
    }

    /* ------------------------------ 交互事件 ------------------------------ */

    _bindEvents() {
      const c = this.canvas;

      c.addEventListener('mousedown', (e) => {
        if (!this.baseImg) return;
        if (e.button === 1) { // 中键平移
          this.panning = true;
          this.lastPanX = e.clientX;
          this.lastPanY = e.clientY;
          c.style.cursor = 'grabbing';
          e.preventDefault();
          return;
        }
        if (e.button === 0) {
          const hit = this.hitTest(e.clientX, e.clientY);
          if (hit) {
            const p = this._toImageCoords(e.clientX, e.clientY);
            this.draggingBox = hit;
            this.dragOffX = p.x - hit.x;
            this.dragOffY = p.y - hit.y;
            this.boxes.forEach(b => (b.selected = b === hit));
            this.render();
            this.cb.onSelect && this.cb.onSelect(hit);
          } else {
            this.boxes.forEach(b => (b.selected = false));
            this.render();
            this.cb.onSelect && this.cb.onSelect(null);
          }
        }
      });

      window.addEventListener('mousemove', (e) => {
        if (this.panning) {
          this.panX += e.clientX - this.lastPanX;
          this.panY += e.clientY - this.lastPanY;
          this.lastPanX = e.clientX;
          this.lastPanY = e.clientY;
          this.render();
          return;
        }
        if (this.draggingBox) {
          const p = this._toImageCoords(e.clientX, e.clientY);
          let nx = p.x - this.dragOffX;
          let ny = p.y - this.dragOffY;
          nx = Math.max(0, Math.min(nx, Math.max(0, this.natW - this.draggingBox.width)));
          ny = Math.max(0, Math.min(ny, Math.max(0, this.natH - this.draggingBox.height)));
          this.draggingBox.x = nx;
          this.draggingBox.y = ny;
          this.render();
        }
      });

      window.addEventListener('mouseup', (e) => {
        if (e.button === 1 && this.panning) {
          this.panning = false;
          c.style.cursor = '';
          return;
        }
        if (e.button === 0 && this.draggingBox) {
          this.draggingBox = null;
          this.render();
        }
      });

      // Ctrl + 滚轮：以鼠标为锚点缩放
      c.addEventListener('wheel', (e) => {
        if (e.ctrlKey && this.baseImg) {
          e.preventDefault();
          this.zoomAt(e.deltaY > 0 ? 1 / 1.1 : 1.1, e.clientX, e.clientY);
        }
      }, { passive: false });

      // 右键：命中文字框则弹自定义菜单
      c.addEventListener('contextmenu', (e) => {
        if (!this.baseImg) return;
        const hit = this.hitTest(e.clientX, e.clientY);
        if (hit) {
          e.preventDefault();
          this.boxes.forEach(b => (b.selected = b === hit));
          this.render();
          this.cb.onContext && this.cb.onContext(hit, e.clientX, e.clientY);
        }
      });

      c.addEventListener('mousedown', () => c.focus && c.focus());
    }
  }

  window.ToiCanvasEngine = CanvasEngine;
})();
