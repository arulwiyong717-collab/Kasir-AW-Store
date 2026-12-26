import test from "node:test";
import assert from "node:assert/strict";
import {
  extractVisualFingerprint,
  compareVisualFingerprints,
  rankVisualMatches,
} from "./visualMatch.ts";

function makeSolidImage(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

function makeSplitImage(
  w: number,
  h: number,
  top: [number, number, number],
  bottom: [number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const c = y < h / 2 ? top : bottom;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = c[0];
      buf[idx + 1] = c[1];
      buf[idx + 2] = c[2];
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function rotate90(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = h - 1 - y;
      const ny = x;
      const si = (y * w + x) * 4;
      const di = (ny * h + nx) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3];
    }
  }
  return dst;
}

test("matches identical and lighting-shifted packaging above distinct colors", () => {
  const redYellow = makeSplitImage(32, 32, [220, 40, 40], [240, 200, 40]);
  const darkerRedYellow = makeSplitImage(32, 32, [165, 30, 30], [180, 150, 30]);
  const blueWhite = makeSplitImage(32, 32, [25, 110, 220], [245, 245, 245]);

  const q = extractVisualFingerprint(darkerRedYellow, 32, 32);
  const sSame = compareVisualFingerprints(q, extractVisualFingerprint(redYellow, 32, 32));
  const sDiff = compareVisualFingerprints(q, extractVisualFingerprint(blueWhite, 32, 32));

  assert.ok(sSame >= 90, `expected same lighting-shifted >= 90, got ${sSame}`);
  assert.ok(sDiff < 40, `expected different color < 40, got ${sDiff}`);
});

test("matches rotated 90deg product frame accurately", () => {
  const upright = makeSplitImage(32, 32, [20, 160, 80], [245, 230, 50]);
  const rotated = rotate90(upright, 32, 32);

  const sRot = compareVisualFingerprints(
    extractVisualFingerprint(rotated, 32, 32),
    extractVisualFingerprint(upright, 32, 32)
  );
  assert.ok(sRot >= 90, `expected rotated match >= 90, got ${sRot}`);
});

test("rankVisualMatches puts best match first and flags confident when clear gap exists", () => {
  const red = makeSolidImage(24, 24, 220, 30, 30);
  const green = makeSolidImage(24, 24, 30, 180, 60);
  const blue = makeSolidImage(24, 24, 30, 80, 220);

  const ranked = rankVisualMatches(
    extractVisualFingerprint(makeSolidImage(24, 24, 200, 35, 35), 24, 24),
    [
      { productId: "p-green", fp: extractVisualFingerprint(green, 24, 24) },
      { productId: "p-red", fp: extractVisualFingerprint(red, 24, 24) },
      { productId: "p-blue", fp: extractVisualFingerprint(blue, 24, 24) },
    ],
    3
  );

  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].productId, "p-red");
  assert.equal(ranked[0].confident, true);
  assert.equal(ranked[1].confident, false);
});
