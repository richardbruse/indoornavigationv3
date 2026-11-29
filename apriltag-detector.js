/**
 * Eigenständiger AprilTag (tag36h11) Detektor in reinem JavaScript
 * Ohne externe CDN- oder WASM-Abhängigkeiten.
 */
(function (global) {
  "use strict";

  // Offizielle tag36h11 36-Bit-Codes (IDs 0 bis 19)
  const TAG36H11_CODES = [
    0xd7e00984bn, // 0
    0xdda77715cn, // 1
    0xe870955a4n, // 2
    0xed41e3c78n, // 3
    0xf7f1c9a2en, // 4
    0xfb84d60f9n, // 5
    0x038620046n, // 6
    0x07671f0e3n, // 7
    0x0b481e180n, // 8
    0x0f291d21dn, // 9
    0x130a1c2ban, // 10
    0x16eb1b357n, // 11
    0x1acc1a3f4n, // 12
    0x1ead19491n, // 13
    0x228e1852en, // 14
    0x266f175cbn, // 15
    0x2a5016668n, // 16
    0x2e3115705n, // 17
    0x3212147a2n, // 18
    0x35f31383fn  // 19
  ];

  function rotate90(code) {
    let out = 0n;
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        const srcBit = BigInt(35 - (r * 6 + c));
        const bit = (code >> srcBit) & 1n;
        const nr = c;
        const nc = 5 - r;
        const dstBit = BigInt(35 - (nr * 6 + nc));
        out |= bit << dstBit;
      }
    }
    return out;
  }

  function hammingDistance(a, b) {
    let x = a ^ b;
    let dist = 0;
    while (x > 0n) {
      dist += Number(x & 1n);
      x >>= 1n;
    }
    return dist;
  }

  // Lookup-Tabelle inkl. aller 4 Rotationen aufbauen
  const DICTIONARY = [];
  TAG36H11_CODES.forEach((baseCode, id) => {
    let cur = baseCode;
    for (let rot = 0; rot < 4; rot++) {
      DICTIONARY.push({ id, rot, code: cur });
      cur = rotate90(cur);
    }
  });

  // 4-Punkt-Homographie (Einheitsquadrat [0,1]^2 -> Bildkoordinaten)
  function computeHomography(corners) {
    const [p0, p1, p2, p3] = corners;
    const dx1 = p1.x - p2.x, dy1 = p1.y - p2.y;
    const dx2 = p3.x - p2.x, dy2 = p3.y - p2.y;
    const sx = p0.x - p1.x + p2.x - p3.x;
    const sy = p0.y - p1.y + p2.y - p3.y;

    const denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) < 1e-6) return null;

    const g = (sx * dy2 - sy * dx2) / denom;
    const h = (dx1 * sy - dy1 * sx) / denom;
    const a = p1.x - p0.x + g * p1.x;
    const b = p3.x - p0.x + h * p3.x;
    const c = p0.x;
    const d = p1.y - p0.y + g * p1.y;
    const e = p3.y - p0.y + h * p3.y;
    const f = p0.y;

    return [a, b, c, d, e, f, g, h];
  }

  function project(H, u, v) {
    const w = H[6] * u + H[7] * v + 1.0;
    return {
      x: (H[0] * u + H[1] * v + H[2]) / w,
      y: (H[3] * u + H[4] * v + H[5]) / w
    };
  }

  // Adaptiver Schwellenwert über Integralbild
  function binarizeAdaptive(gray, w, h) {
    const integral = new Uint32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      const rowOffset = y * w;
      const intRow = (y + 1) * (w + 1);
      const prevRow = y * (w + 1);
      for (let x = 0; x < w; x++) {
        rowSum += gray[rowOffset + x];
        integral[intRow + x + 1] = integral[prevRow + x + 1] + rowSum;
      }
    }

    const bin = new Uint8Array(w * h);
    const radius = Math.max(8, (w / 24) | 0);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      const rowOffset = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * (w + 1) + (x2 + 1)] -
          integral[y1 * (w + 1) + (x2 + 1)] -
          integral[(y2 + 1) * (w + 1) + x1] +
          integral[y1 * (w + 1) + x1];
        const mean = sum / area;
        bin[rowOffset + x] = gray[rowOffset + x] < mean - 10 ? 1 : 0; // 1 = schwarz
      }
    }
    return bin;
  }

  // Zusammenhängende schwarze Regionen & Quad-Ecken finden
  function findQuads(bin, w, h) {
    const visited = new Uint8Array(w * h);
    const quads = [];
    const stack = new Int32Array(w * h);
    const minArea = (w * h) * 0.0015;
    const maxArea = (w * h) * 0.75;

    for (let y = 2; y < h - 2; y += 2) {
      for (let x = 2; x < w - 2; x += 2) {
        const startIdx = y * w + x;
        if (bin[startIdx] === 0 || visited[startIdx]) continue;

        let sp = 0;
        stack[sp++] = startIdx;
        visited[startIdx] = 1;

        let count = 0;
        let minX = x, maxX = x, minY = y, maxY = y;
        const borderPts = [];

        while (sp > 0) {
          const idx = stack[--sp];
          const cx = idx % w;
          const cy = (idx / w) | 0;
          count++;

          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          const isEdge =
            cx <= 1 || cx >= w - 2 || cy <= 1 || cy >= h - 2 ||
            bin[idx - 1] === 0 || bin[idx + 1] === 0 ||
            bin[idx - w] === 0 || bin[idx + w] === 0;

          if (isEdge) {
            borderPts.push({ x: cx, y: cy });
          }

          const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
          for (let n = 0; n < 4; n++) {
            const ni = neighbors[n];
            if (ni >= 0 && ni < w * h && bin[ni] === 1 && !visited[ni]) {
              visited[ni] = 1;
              stack[sp++] = ni;
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const bboxArea = bw * bh;
        if (bboxArea < minArea || bboxArea > maxArea) continue;
        const aspect = bw / bh;
        if (aspect < 0.45 || aspect > 2.2) continue;
        if (borderPts.length < 24) continue;

        // 4 äußerste Ecken über Extremwerte von (x+y) und (x-y) schätzen
        let tl = borderPts[0], br = borderPts[0];
        let tr = borderPts[0], bl = borderPts[0];
        let minSum = Infinity, maxSum = -Infinity;
        let maxDiff = -Infinity, minDiff = Infinity;

        for (let i = 0; i < borderPts.length; i++) {
          const p = borderPts[i];
          const s = p.x + p.y;
          const d = p.x - p.y;
          if (s < minSum) { minSum = s; tl = p; }
          if (s > maxSum) { maxSum = s; br = p; }
          if (d > maxDiff) { maxDiff = d; tr = p; }
          if (d < minDiff) { minDiff = d; bl = p; }
        }

        // Prüfen, ob die 4 Ecken ein gültiges Viereck bilden
        const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
        const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
        const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
        const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);

        if (Math.min(topW, botW, leftH, rightH) < 14) continue;
        quads.push([tl, tr, br, bl]);
      }
    }
    return quads;
  }

  function decodeQuad(gray, w, h, corners) {
    const H = computeHomography(corners);
    if (!H) return null;

    // 8x8 Raster (äußerer 1-Modul-Rand = schwarz, innere 6x6 = Daten)
    let blackBorderHits = 0;
    let blackBorderTotal = 0;
    let whiteSum = 0, whiteCount = 0;
    let blackSum = 0, blackCount = 0;

    // Dynamische Helligkeitsschwelle aus schwarzem Rahmen vs. weißer Außenumgebung
    for (let i = 0; i < 8; i++) {
      const coords = [
        [i, 0], [i, 7], [0, i], [7, i]
      ];
      for (const [c, r] of coords) {
        const pt = project(H, (c + 0.5) / 8, (r + 0.5) / 8);
        const px = Math.round(pt.x), py = Math.round(pt.y);
        if (px < 0 || px >= w || py < 0 || py >= h) return null;
        blackSum += gray[py * w + px];
        blackCount++;
      }
    }

    // Weiße Ruhezone knapp außerhalb prüfen (-0.5 und 8.5)
    for (let i = 1; i < 7; i++) {
      const coords = [
        [i, -0.45], [i, 8.45], [-0.45, i], [8.45, i]
      ];
      for (const [c, r] of coords) {
        const pt = project(H, c / 8, r / 8);
        const px = Math.round(pt.x), py = Math.round(pt.y);
        if (px >= 0 && px < w && py >= 0 && py < h) {
          whiteSum += gray[py * w + px];
          whiteCount++;
        }
      }
    }

    if (whiteCount < 8) return null;
    const avgBlack = blackSum / blackCount;
    const avgWhite = whiteSum / whiteCount;
    if (avgWhite - avgBlack < 25) return null; // Zu wenig Kontrast

    const threshold = (avgBlack + avgWhite) * 0.5;

    // 6x6 Datenbits auslesen
    let code = 0n;
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        const u = (c + 1.5) / 8;
        const v = (r + 1.5) / 8;
        const pt = project(H, u, v);
        const px = Math.round(pt.x), py = Math.round(pt.y);
        if (px < 0 || px >= w || py < 0 || py >= h) return null;
        const val = gray[py * w + px];
        const bit = val > threshold ? 1n : 0n; // 1 = weiß, 0 = schwarz
        code = (code << 1n) | bit;
      }
    }

    // Bestes Match im Dictionary suchen (max. Hamming-Distanz 2)
    let bestMatch = null;
    let bestDist = 3;
    for (let i = 0; i < DICTIONARY.length; i++) {
      const dist = hammingDistance(code, DICTIONARY[i].code);
      if (dist < bestDist) {
        bestDist = dist;
        bestMatch = DICTIONARY[i];
        if (dist === 0) break;
      }
    }

    if (!bestMatch) return null;

    return {
      id: bestMatch.id,
      hamming: bestDist,
      corners: corners
    };
  }

  global.PureAprilTagDetector = {
    detect: function (gray, width, height) {
      const bin = binarizeAdaptive(gray, width, height);
      const quads = findQuads(bin, width, height);
      const results = [];
      for (let i = 0; i < quads.length; i++) {
        const decoded = decodeQuad(gray, width, height, quads[i]);
        if (decoded) {
          results.push(decoded);
        }
      }
      return results;
    }
  };
})(window);
