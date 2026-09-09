// LaTeX 公式渲染：MathJax(tex-svg) 将 TeX 转为“纯矢量 SVG”（字形即 path，
// 不含 foreignObject），再经同源 Blob URL 变为 HTMLImageElement 供 Canvas 绘制。
// 关键：纯 SVG 绘制到 canvas 不会被标记 cross-origin tainted，因此可正常 getImageData/导出；
// 这也是不采用 KaTeX + foreignObject 方案的原因（后者会污染画布导致无法保存）。
(function () {
  'use strict';

  const cache = new Map();
  let startupPromise = null;

  // 等待 MathJax 自启动完成（tex-svg.js 为 UMD，加载后挂到 window.MathJax）
  function ready() {
    if (!startupPromise) {
      startupPromise = new Promise((resolve, reject) => {
        const t0 = Date.now();
        (function poll() {
          if (window.MathJax && window.MathJax.startup && typeof window.MathJax.tex2svg === 'function') {
            window.MathJax.startup.promise.then(resolve).catch(reject);
          } else if (Date.now() - t0 > 15000) {
            reject(new Error('MathJax 加载超时'));
          } else {
            setTimeout(poll, 30);
          }
        })();
      });
    }
    return startupPromise;
  }

  function svgToImage(svgText) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('公式 SVG 渲染失败')); };
      img.src = url;
    });
  }

  // 渲染单个公式为图像
  // code: 不含 $ 的 TeX 源码；fontSize: 原图坐标下的像素字号
  // 返回 { img, w, h }（像素尺寸，即原图坐标系下文字框尺寸）
  async function renderLatex(code, fontSize, opts = {}) {
    const bold = !!opts.bold;
    const key = `${code}|${fontSize}|${bold}`;
    if (cache.has(key)) return cache.get(key);
    await ready();

    // 粗体：用 amsmath 的 boldsymbol 包裹（对数字/拉丁/希腊字母与运算符生效）
    const tex = bold ? `\\boldsymbol{${code}}` : code;
    let svgEl;
    try {
      const node = window.MathJax.tex2svg(tex, { display: true, em: 16, ex: 8, containerWidth: 1280 });
      svgEl = node.querySelector('svg');
      if (!svgEl) throw new Error('无 SVG 输出');
    } catch (err) {
      // 解析失败时退化为原文文本，保证流程不中断
      const node = window.MathJax.tex2svg(`\\text{${String(code).replace(/([{}\\])/g, '\\$1')}}`, { display: true });
      svgEl = node.querySelector('svg');
    }

    // viewBox 单位为 1000 / em，据此把公式缩放到目标字号对应的像素尺寸
    const vb = (svgEl.getAttribute('viewBox') || '0 0 1000 1000').split(/\s+/).map(Number);
    const vbW = vb[2], vbH = vb[3];
    const w = Math.max(1, Math.round((vbW / 1000) * fontSize));
    const h = Math.max(1, Math.round((vbH / 1000) * fontSize));

    // 显式指定像素宽高（保留 viewBox 做等比映射）
    svgEl.setAttribute('width', String(w));
    svgEl.setAttribute('height', String(h));
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    const svgText = new XMLSerializer().serializeToString(svgEl);
    const img = await svgToImage(svgText);

    const result = { img, w, h };
    cache.set(key, result);
    return result;
  }

  function clearCache() { cache.clear(); }

  window.ToiLatex = { renderLatex, clearCache, ready };
})();
