// 纯 JS 图像编码器：BMP(24bit) 与 TIFF(未压缩 RGB)。
// PNG / JPEG 由 Canvas 原生 toBlob 支持，无需在此实现。
// 输入统一为 ImageData（RGBA）；BMP/TIFF 无 alpha 通道，按白底合成（等价 PIL 的 RGBA->RGB）。
(function () {
  'use strict';

  // RGBA -> 白底 RGB，返回 Uint8Array
  function flattenOnWhite(imageData) {
    const { width: w, height: h, data } = imageData;
    const out = new Uint8Array(w * h * 3);
    let p = 0, q = 0;
    for (let i = 0; i < w * h; i++) {
      const r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
      if (a === 255) {
        out[q] = r; out[q + 1] = g; out[q + 2] = b;
      } else if (a === 0) {
        out[q] = 255; out[q + 1] = 255; out[q + 2] = 255;
      } else {
        const af = a / 255;
        out[q] = Math.round(r * af + 255 * (1 - af));
        out[q + 1] = Math.round(g * af + 255 * (1 - af));
        out[q + 2] = Math.round(b * af + 255 * (1 - af));
      }
      p += 4; q += 3;
    }
    return out;
  }

  // ---------------- BMP：24-bit BI_RGB，自下而上，每行 4 字节对齐 ----------------
  function encodeBMP(imageData) {
    const w = imageData.width, h = imageData.height;
    const rgb = flattenOnWhite(imageData);
    const rowSize = Math.floor((24 * w + 31) / 32) * 4; // 行字节数（4 的倍数）
    const pixelArraySize = rowSize * h;
    const fileSize = 14 + 40 + pixelArraySize;
    const buf = new ArrayBuffer(fileSize);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);

    // BITMAPFILEHEADER
    dv.setUint16(0, 0x4d42, true);          // 'BM'
    dv.setUint32(2, fileSize, true);
    dv.setUint32(6, 0, true);               // reserved
    dv.setUint32(10, 14 + 40, true);        // pixel data offset
    // BITMAPINFOHEADER
    dv.setUint32(14, 40, true);
    dv.setInt32(18, w, true);
    dv.setInt32(22, h, true);               // 正数 = bottom-up
    dv.setUint16(26, 1, true);              // planes
    dv.setUint16(28, 24, true);             // bpp
    dv.setUint32(30, 0, true);              // BI_RGB
    dv.setUint32(34, pixelArraySize, true);
    dv.setUint32(38, 2835, true);           // 72 DPI ≈ 2835 px/m
    dv.setUint32(42, 2835, true);
    dv.setUint32(46, 0, true);
    dv.setUint32(50, 0, true);

    let offset = 54;
    for (let y = h - 1; y >= 0; y--) {
      let row = offset + (h - 1 - y) * rowSize;
      let src = y * w * 3;
      for (let x = 0; x < w; x++) {
        u8[row++] = rgb[src + 2]; // B
        u8[row++] = rgb[src + 1]; // G
        u8[row++] = rgb[src];     // R
        src += 3;
      }
      // 行填充字节保持 0
    }
    return u8;
  }

  // ---------------- TIFF：Little-Endian，未压缩 RGB（单 strip） ----------------
  function encodeTIFF(imageData) {
    const w = imageData.width, h = imageData.height;
    const rgb = flattenOnWhite(imageData);
    const pixelsLen = rgb.length;

    // 布局：8(header) + IFD(2 + 10*12 + 4) = 134；BitsPerSample 数组 6 字节；随后像素
    const ifdOffset = 8;
    const entries = 10;
    const ifdSize = 2 + entries * 12 + 4;
    const bitsOffset = ifdOffset + ifdSize;     // 134
    const pixelsOffset = bitsOffset + 6;        // 140
    const total = pixelsOffset + pixelsLen;

    const buf = new ArrayBuffer(total);
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);

    // Header
    dv.setUint16(0, 0x4949, true);  // 'II'
    dv.setUint16(2, 42, true);
    dv.setUint32(4, ifdOffset, true);

    let e = ifdOffset + 2;
    function entry(tag, type, count, valueOrOffset) {
      dv.setUint16(e, tag, true);
      dv.setUint16(e + 2, type, true);   // 1=BYTE 2=ASCII 3=SHORT 4=LONG
      dv.setUint32(e + 4, count, true);
      // SHORT(count<=2) 内联放在 value 字段前 2/4 字节
      if (type === 3 && count === 1) dv.setUint16(e + 8, valueOrOffset, true);
      else dv.setUint32(e + 8, valueOrOffset, true);
      e += 12;
    }

    entry(256, 4, 1, w);                 // ImageWidth
    entry(257, 4, 1, h);                 // ImageLength
    entry(258, 3, 3, bitsOffset);        // BitsPerSample -> [8,8,8]
    entry(259, 3, 1, 1);                 // Compression = none
    entry(262, 3, 1, 2);                 // Photometric = RGB
    entry(273, 4, 1, pixelsOffset);      // StripOffsets
    entry(277, 3, 1, 3);                 // SamplesPerPixel
    entry(278, 4, 1, h);                 // RowsPerStrip
    entry(279, 4, 1, pixelsLen);         // StripByteCounts
    entry(284, 3, 1, 1);                 // PlanarConfiguration = chunky
    dv.setUint32(e, 0, true);            // next IFD = 0

    // BitsPerSample [8,8,8]
    dv.setUint16(bitsOffset, 8, true);
    dv.setUint16(bitsOffset + 2, 8, true);
    dv.setUint16(bitsOffset + 4, 8, true);

    u8.set(rgb, pixelsOffset);
    return u8;
  }

  window.ToiEncoders = { encodeBMP, encodeTIFF, flattenOnWhite };
})();
