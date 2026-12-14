/* https://github.com/nordify/css-liquid-glass/tree/00cfe6f9b15b72211853f190206bec6493907454
MIT License

Copyright (c) 2026 Nordify

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
// maps.ts + liquid-glass.ts, types and ES module syntax removed for offline use.
(() => {
/* Displacement maps for refraction and reflection, built as a nine-slice.

   Both maps only depend on the distance to the edge and the outward normal.
   On a rounded rectangle the normal is constant along a straight edge and
   radial in a corner, so each map splits into four corner tiles, four edge
   tiles and a neutral centre. The tiles are normalised, so a size change is
   just re-laying them (x/y/width/height), never rebaking.

   Every tile is a tiny greyscale PNG data URL. Grey on purpose: on Display-P3
   screens Chrome converts coloured filter inputs into the display profile,
   which leaks green into red and twists the image. Grey and alpha survive. */

const SLOTS = ["tl", "tr", "br", "bl", "top", "right", "bottom", "left"]         ;
const CORNERS = ["tl", "tr", "br", "bl"]         ;
const EDGES = ["top", "right", "bottom", "left"]         ;







/** Space around the element in CSS px: top, right, bottom, left. */


const CORNER_TEX = 32;
const LINE_TEX = 128;

const clamp255 = (v        ) => Math.max(0, Math.min(255, Math.round(v)));

/* --- A minimal synchronous PNG encoder (zlib "stored", no compression) --- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crc32 = (bytes            ) => {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
};

const chunk = (type        , data            ) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** `channels` 1 = grey, 2 = grey + alpha. Stored (uncompressed) deflate
 *  blocks of at most 65535 bytes each. */
function encodePng(w        , h        , channels       , pixels            ) {
  const row = w * channels;
  const raw = new Uint8Array((row + 1) * h);
  for (let y = 0; y < h; y++) raw.set(pixels.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);

  const len = raw.length;
  const blocks = Math.max(1, Math.ceil(len / 65535));
  const z = new Uint8Array(2 + blocks * 5 + len + 4);
  z.set([0x78, 0x01]);
  let at = 2;
  for (let k = 0; k < blocks; k++) {
    const part = raw.subarray(k * 65535, Math.min(len, (k + 1) * 65535));
    const n = part.length;
    z.set([k === blocks - 1 ? 1 : 0, n & 255, n >>> 8, ~n & 255, (~n >>> 8) & 255], at);
    z.set(part, at + 5);
    at += 5 + n;
  }
  let a = 1;
  let b = 0;
  for (let i = 0; i < len; i++) {
    a = (a + raw[i]) % 65521;
    b = (b + a) % 65521;
  }
  new DataView(z.buffer).setUint32(at, ((b << 16) | a) >>> 0);

  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w);
  hv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = channels === 1 ? 0 : 4;

  let bin = "";
  for (const part of [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", z),
    chunk("IEND", new Uint8Array(0)),
  ])
    for (let i = 0; i < part.length; i++) bin += String.fromCharCode(part[i]);
  return "data:image/png;base64," + btoa(bin);
}

const grayPng = (w        , h        , value                                  ) => {
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = clamp255(value(x, y));
  return encodePng(w, h, 1, px);
};

/** White with an alpha channel, for masks (which only read alpha). */
const maskPng = (w        , h        , alpha                                  ) => {
  const px = new Uint8Array(w * h * 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      px[(y * w + x) * 2] = 255;
      px[(y * w + x) * 2 + 1] = clamp255(alpha(x, y) * 255);
    }
  return encodePng(w, h, 2, px);
};

/* --- Tile helpers --------------------------------------------------------- */

const lineTile = (vertical         , value                       ) =>
  vertical
    ? grayPng(1, LINE_TEX, (_, y) => value((y + 0.5) / LINE_TEX))
    : grayPng(LINE_TEX, 1, (x) => value((x + 0.5) / LINE_TEX));

/** Edge tiles reach as deep as the corners (R), so they shrink in step with
 *  them when `sliceRect` clamps a tile into a smaller box. */
const tileReach = (R        , short        ) => Math.max(2, Math.min(Math.floor(short / 2), Math.ceil(R)));

/** Arc centre of each corner, in tile coordinates. */
const cornerCenters = (R        )                                   => ({
  tl: [R, R],
  tr: [0, R],
  br: [0, 0],
  bl: [R, 0],
});

/** `value(q)`: q = 1 at the edge, 0 at depth R. Constant along the edge, so
 *  the tile is one texel wide and stretched. */
const edgeTile = (dir      , reach        , R        , value                       ) => {
  const edgeAtZero = dir === "top" || dir === "left";
  return lineTile(dir === "top" || dir === "bottom", (f) => value(1 - ((edgeAtZero ? f : 1 - f) * reach) / R));
};

/** Radial around the arc centre, `value(q)` with q = distance / R. */
const cornerTile = (key        , value                       ) => {
  const [cx, cy] = cornerCenters(1)[key];
  return grayPng(CORNER_TEX, CORNER_TEX, (x, y) =>
    value(Math.min(1, Math.hypot((x + 0.5) / CORNER_TEX - cx, (y + 0.5) / CORNER_TEX - cy)))
  );
};

/** Magnitude times direction for one axis of a corner, baked into one tile.
 *  Doing this multiply inside the filter costs a feComposite plus two extra
 *  feImage per corner and axis. */
const productTile = (
  key        ,
  magnitude                       ,
  axis      ,
  direction                       ,
  R
) => {
  const [cx, cy] = cornerCenters(1)[key];
  const v0 = direction(0);
  const v1 = direction(R);
  return grayPng(CORNER_TEX, CORNER_TEX, (x, y) => {
    const q = Math.min(1, Math.hypot((x + 0.5) / CORNER_TEX - cx, (y + 0.5) / CORNER_TEX - cy));
    const A = Math.max(0, Math.min(255, magnitude(q))) / 255;
    const f = ((axis === "x" ? x : y) + 0.5) / CORNER_TEX;
    const D = Math.max(0, Math.min(255, v0 + (v1 - v0) * f)) / 255;
    return (0.5 + A * (D - 0.5)) * 255;
  });
};

const perCorner = (tile                         ) => ({ tl: tile("tl"), tr: tile("tr"), br: tile("br"), bl: tile("bl") });

/**
 * Where a tile sits in a `w` x `h` box, offset by `ox`/`oy`. The radius is
 * clamped to the box, so a map baked for a larger shape can be laid into any
 * smaller one. Degenerate tiles get 0.01px: a filter primitive with a zero
 * subregion is disabled, and engines disagree on what it then outputs.
 */
function sliceRect(slot      , w        , h        , r        , reach        , ox = 0, oy = 0)            {
  r = Math.max(0.01, Math.min(r, w / 2, h / 2));
  const mid = Math.max(0.01, w - 2 * r);
  const col = Math.max(0.01, h - 2 * r);
  const d = Math.max(0.01, Math.min(reach, Math.min(w, h) / 2));
  const rect = (x        , y        , sw        , sh        ) => ({
    x: x + ox,
    y: y + oy,
    w: Math.max(0.01, sw),
    h: Math.max(0.01, sh),
  });
  switch (slot) {
    case "tl":
      return rect(0, 0, r, r);
    case "tr":
      return rect(w - r, 0, r, r);
    case "br":
      return rect(w - r, h - r, r, r);
    case "bl":
      return rect(0, h - r, r, r);
    case "top":
      return rect(r, 0, mid, d);
    case "bottom":
      return rect(r, h - d, mid, d);
    case "left":
      return rect(0, r, d, col);
    case "right":
      return rect(w - d, r, d, col);
  }
}

/* --- Refraction ----------------------------------------------------------

   The profile was measured from Apple's play button over a grid. Everything
   is in units of the corner radius R; q is the distance from the arc centre
   over R. P(q) is how far the glass samples INWARDS at that point.

     centre  1:1 up to q = 0.61, no magnification
     bulge   a soft S-step to 0.49 R: the image folds, lines turn into loops
     lip     the last few percent pull nearly the centre out to the rim,
             softly capped so lines do not snap into stubs */

const REFR_BAND = 0.39;
const REFR_DEPTH = 0.5;
const REFR_LIP_BAND = 0.3;
const REFR_LIP = 5;
const REFR_LIP_POW = 5;
/** Stretches the whole profile; 1 is the measured width. */
const REFR_WIDTH = 1.1;
const REFR_REACH = 1.5;
/** Extra pull towards the long axis' centre, so straight pill edges bend
 *  visibly. Not measured: a circle has no straight edge. 0 turns it off. */
const REFR_TILT = 0.2;
const REFR_HEAD = 1 + REFR_TILT;

/** Depth of the folding band in R. The `.lg-fold` layer covers exactly it. */
const REFR_FOLD_DEPTH = REFR_BAND * REFR_WIDTH;

const refrProfile = (q        ) => {
  const s = 1 - (1 - q) / REFR_WIDTH;
  const u = Math.max(0, Math.min(1, (s - (1 - REFR_BAND)) / REFR_BAND));
  const v = Math.max(0, Math.min(1, (s - (1 - REFR_LIP_BAND)) / REFR_LIP_BAND));
  const d = (REFR_DEPTH * u * u * (3 - 2 * u) + REFR_LIP * Math.pow(v, REFR_LIP_POW)) * REFR_WIDTH;
  if (q <= 1e-6 || d <= 0) return 0;
  const cap = q * REFR_REACH;
  const x = d / cap;
  return (cap * x) / Math.pow(1 + x ** 4, 0.25);
};

const REFR_PEAK = (() => {
  let m = 1e-6;
  for (let i = 1; i <= 1000; i++) m = Math.max(m, refrProfile(i / 1000) / (i / 1000));
  return m;
})();

const REFR_MAG_PEAK = (() => {
  let m = 1e-6;
  for (let i = 0; i <= 1000; i++) m = Math.max(m, refrProfile(i / 1000));
  return m;
})();












/** Multiplies two values encoded around 0.5: 0.5 + 2(a - 0.5)(b - 0.5). */
const TILT_MULTIPLY = { k1: 2, k2: -1, k3: -1, k4: 1 }         ;
/** y field into alpha (a = 0.5 + 0.5y), so x can be masked by it with "in".
 *  Maps stay grey + alpha until the last matrix: on a Display-P3 screen Chrome
 *  colour-manages coloured filter values (feComposite arithmetic, feBlend),
 *  which mixes G into R and bends the picture into an S. Costs y a bit. */
const PACK_Y = "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.5 0 0 0 0.5";
/** Grey x and y (0..255 each) as one grey + alpha PNG in the form PACK_Y and
 *  the "in" composite make of them: x in grey, y in alpha. */
function packedFieldPng(w        , h        , x                   , y                   ) {
  const px = new Uint8Array(w * h * 2);
  for (let k = 0; k < w * h; k++) {
    px[2 * k] = clamp255(x[k] );
    px[2 * k + 1] = clamp255(127.5 + y[k]  / 2);
  }
  return encodePng(w, h, 2, px);
}
/** R = x, G = 2a - 1 = y, B = 0, A = 1. Goes straight into feDisplacementMap. */
const UNPACK = "1 0 0 0 0  0 0 0 2 -1  0 0 0 0 0  0 0 0 0 1";

/** `k3` for adding the tilt in this box. Zero on a circle (no straight run). */
const tiltGain = (map               , w        , h        ) => {
  const r = Math.max(0.01, Math.min(map.slice.r, w / 2, h / 2));
  const straight = Math.max(0, Math.min(1, (w / 2 - r) / r));
  return (REFR_TILT * straight * REFR_MAG_PEAK) / (REFR_PEAK * REFR_HEAD);
};

/** feDisplacementMap `scale` in CSS px for the box the map is laid into. */
const refractionScale = (map               , w        , h        ) =>
  2 * map.gain * Math.max(0.01, Math.min(map.slice.r, w / 2, h / 2));

let tiltRamp                = null;

function buildRefraction(short        , radius        )                {
  const R = Math.max(0.01, Math.min(radius, short / 2));
  const reach = tileReach(R, short);

  // feDisplacementMap samples further right/down above 128, so "inwards" on
  // the right edge (outward normal +1) means below 128.
  const edge = (dir      ) => {
    const n = dir === "left" || dir === "top" ? -1 : 1;
    return edgeTile(dir, reach, R, (q) => 128 - n * (refrProfile(q) / (REFR_PEAK * REFR_HEAD)) * 127.5);
  };

  const magnitude = (q        ) => (q > 1e-4 ? refrProfile(q) / q / (REFR_PEAK * REFR_HEAD) : 0) * 255;
  const centers = cornerCenters(R);
  const dir = (axis      ) => (key        ) => {
    const c = centers[key][axis === "x" ? 0 : 1];
    return productTile(key, magnitude, axis, (p) => (0.5 + (0.5 * (c - p)) / R) * 255, R);
  };

  const tilt = (sign        ) => (q        ) => 128 + (sign * refrProfile(q) * 127.5) / REFR_MAG_PEAK;

  return {
    slice: { r: R, reach, img: { top: edge("top"), right: edge("right"), bottom: edge("bottom"), left: edge("left") } },
    prod: { x: perCorner(dir("x")), y: perCorner(dir("y")) },
    tilt: {
      r: R,
      reach,
      img: {
        ...perCorner((key) => cornerTile(key, tilt(key === "tl" || key === "bl" ? 1 : -1))),
        top: edgeTile("top", reach, R, tilt(1)),
        bottom: edgeTile("bottom", reach, R, tilt(1)),
        left: edgeTile("left", reach, R, tilt(1)),
        right: edgeTile("right", reach, R, tilt(-1)),
      },
    },
    tiltRamp: (tiltRamp ??= lineTile(false, (f) => 255 * (1 - f))),
    gain: REFR_PEAK * REFR_HEAD,
  };
}

/** Where the tilt fades in, as a share of the peak displacement. */
const TILT_GATE = [0.2, 0.6]         ;

/**
 * The finished refraction field for one `w` x `h` box, computed per texel
 * from the exact rounded rectangle instead of laid from tiles. The nine-slice
 * meets at seams where neighbouring tiles disagree by a texel, and those
 * seams bend the image visibly ("cuts" at every tile boundary). Same profile,
 * tilt and encoding as the live graph, for its feDisplacementMap `scale`.
 *
 * `box` is the area the images cover in the filter's user space, `res` their
 * texels per CSS px. Returns the field as one grey + alpha PNG: x in grey,
 * y in alpha as a = 0.5 + 0.5y, which is what PACK_Y and the "in" composite
 * make of the two in the live graph, so it goes straight into UNPACK. One
 * image instead of two halves what feImage copies on every frame; grey and
 * alpha are not colour-managed (see PACK_Y).
 */
function computeRefraction(map               , w        , h        , box           , res        , resX = res) {
  const R = Math.max(0.01, Math.min(map.slice.r, w / 2, h / 2));
  const S = refractionScale(map, w, h);
  const straight = Math.max(0, Math.min(1, (w / 2 - R) / R));
  const run = w - 2 * R;
  const tw = Math.max(1, Math.round(box.w * resX));
  const th = Math.max(1, Math.round(box.h * res));
  const xs = new Float32Array(tw * th);
  const ys = new Float32Array(tw * th);
  for (let j = 0; j < th; j++) {
    const py = box.y + ((j + 0.5) / th) * box.h;
    for (let i = 0; i < tw; i++) {
      const px = box.x + ((i + 0.5) / tw) * box.w;
      // Nearest point of the inner rectangle: the arc centre in a corner,
      // the foot on the edge line along a straight side.
      const vx = px - Math.max(R, Math.min(w - R, px));
      const vy = py - Math.max(R, Math.min(h - R, py));
      const dist = Math.hypot(vx, vy);
      if (dist < 1e-6) continue;
      const P = refrProfile(Math.min(1, dist / R)) * R;
      if (P === 0) continue;
      const side = run > 1e-6 ? Math.max(-1, Math.min(1, 1 - (2 * (px - R)) / run)) : Math.sign(w / 2 - px);
      // The tilt starts only deeper in the band (TILT_GATE): it is small and
      // 8 bits wide, so where it fades out the field steps from 127 to 128
      // in one row, and that row shows as a horizontal cut with the picture
      // above it shifted sideways. Gated, that step lies where the picture
      // is bent and softened anyway.
      const g = Math.min(1, Math.max(0, (P / (R * REFR_MAG_PEAK) - TILT_GATE[0]) / (TILT_GATE[1] - TILT_GATE[0])));
      xs[j * tw + i] = (-P * vx) / dist + REFR_TILT * straight * side * P * g * g * (3 - 2 * g);
      ys[j * tw + i] = (-P * vy) / dist;
    }
  }
  return { xs, ys, tw, th, S };
}

function refractionField(map               , w        , h        , box           , res        , resX = res) {
  const { xs, ys, tw, th, S } = computeRefraction(map, w, h, box, res, resX);
  const enc = (d              ) => Float32Array.from(d, (v) => 255 * (v / S + 0.5));
  return { xy: packedFieldPng(tw, th, enc(xs), enc(ys)) };
}

/* --- Resolution of the baked fields -----------------------------------
   feImage copies its bitmap on every frame, so the fields stay as small as
   the shape allows. Across the short side lives the rim profile, a steep
   step a few px wide: that side keeps at least FIELD_TEXELS texels, full
   resolution on a small element, never under half on a large one. Along
   the long side the field is linear over the straight run (the tilt ramp,
   which bilinear scaling reproduces exactly) and bends only in the caps: a
   quarter of the other side, but at least CAP_TEXELS texels per cap. The
   reflection field is blurred afterwards and needs less, REFL_TEXELS
   across. A 62 px pill keeps full resolution across and about half along
   (83 x 66 texels), a 233 px pill 0.55 across and 0.14 along (148 x 130). */
const FIELD_TEXELS = 96;
const CAP_TEXELS = 14;
const REFL_TEXELS = 32;

/** Texels per CSS px of the baked fields for a w x h box with corner radius
 *  r: `x` and `y` for the refraction field, `refl` for the reflection's. */
function fieldScales(w        , h        , r        ) {
  const short = Math.max(1, Math.min(w, h));
  const fine = Math.min(1, Math.max(0.5, FIELD_TEXELS / short));
  const coarse = Math.min(fine, Math.max(fine / 4, CAP_TEXELS / Math.max(1, r)));
  const refl = Math.min(0.5, Math.max(0.25, REFL_TEXELS / short));
  return w >= h ? { x: coarse, y: fine, refl } : { x: fine, y: coarse, refl };
}

/* --- Reflection ----------------------------------------------------------

   The part of the light that never enters the glass: it pulls in what sits
   NEXT TO the element. A backdrop-filter only sees its own border box, so the
   reflection layer overhangs the element by `pad` and a mask cuts it back to
   the shape. The overhang only feeds the filter, it never shows. */

const IOR = 1.5;
const R0 = ((1 - IOR) / (1 + IOR)) ** 2;
const SIN_CRIT = 1 / IOR;
const EYE_DIST = 2.6;
/** How far the edge reaches out, times the short side. Also the overhang. */
const REFL_REACH = 2.6;
/** Absolute cap on that reach in px. The maps have 8 bits, so the step size
 *  is scale / 255: on a big element an unbounded reach turns the reflection
 *  into stairs and squeezes far-away content into the rim. */
const REFL_REACH_MAX = 160;
const RIM_SPAN = 2;
/** Curvature of the mirrored image: compressed towards the rim like a
 *  curved surface would. 0 is a flat mirror. */
const REFL_CURVE = 1.3;
const REFL_FLOOR = 0.3;
const REFL_INNER = 0.35;
const REFL_FADE = 0.22;
/** Softening of the mirrored image, at least REFL_BLUR px. The maps have 8
 *  bits, so the reflection moves in steps of scale / 255 px; a hard edge in
 *  the reflected content shows them as stairs unless the blur covers them. */
const REFL_BLUR = 1;
const REFL_BLUR_PER_STEP = 1.4;


const dot3 = (a    , b    ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (a    )     => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** Snell's law; null means total internal reflection. */
const refract3 = (i    , n    , eta        )            => {
  const cosi = -dot3(i, n);
  const k = 1 - eta * eta * (1 - cosi * cosi);
  if (k < 0) return null;
  const f = eta * cosi - Math.sqrt(k);
  return [eta * i[0] + f * n[0], eta * i[1] + f * n[1], eta * i[2] + f * n[2]];
};
const smootherstep = (t        ) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
};












/** Mask corner sampling: wedges sit on the fan's EDGES so the corner meets
 *  the edge tile without a jump. Radial stops are denser near the rim. */
const WEDGES = 24;
const CSTOPS = 28;
const cornerAt = (i        ) => 1 - Math.pow(1 - i / CSTOPS, 1.7);

const reflectionScale = (map               , w        , h        ) =>
  (map.scale / map.slice.r) * Math.max(0.01, Math.min(map.slice.r, w / 2, h / 2));

/** Overhang per side for a given free space: the reach, but never past the
 *  viewport. Two spaces with the same overhang give the same map. */
const reflectionPad = (short        , avail              )               => {
  const L = Math.min(REFL_REACH * short, REFL_REACH_MAX);
  const cap = (a        ) => Math.max(0, Math.floor(Math.min(L, a)));
  return [cap(avail[0]), cap(avail[1]), cap(avail[2]), cap(avail[3])];
};

function buildReflection(
  width        ,
  height        ,
  radius        ,
  rim        ,
  strength        ,
  avail
)                       {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const R = Math.max(0.01, Math.min(radius, w / 2, h / 2));

  // Overhang: as far as the edge reaches, but never past the viewport --
  // there is no backdrop out there. Short on room, that side is compressed.
  const L = Math.min(REFL_REACH * short, REFL_REACH_MAX);
  const pad = reflectionPad(short, avail);
  if (Math.max(...pad) < 2) return null;
  const [kT, kR, kB, kL] = pad.map((p) => Math.max(0, Math.min(1, p / L)));

  const band = Math.min(Math.max(13 * rim, short * 0.22), short * 0.45);
  const rimW = Math.max(1, 1.8 * rim);
  const ring = Math.min(band * RIM_SPAN, short / 2 - 1);
  const fadeEnd = Math.min(ring, rimW + short * REFL_FADE);
  const eyeZ = EYE_DIST * long;

  const tanT = Math.tan(REFL_CURVE);
  const reachAt = (D        ) => {
    const u = Math.min(1, Math.max(0, D / ring));
    return REFL_CURVE > 1e-4 ? Math.atan(u * tanT) / REFL_CURVE : u;
  };
  const reflProfile = (q        ) => (L / R) * reachAt(R * (1 - q));

  // Behind the fade the weight is 0, so the corner magnitude may run out
  // towards the centre instead of blowing up with 1/q.
  const qMin = Math.max(0.15, 1 - fadeEnd / R - 0.05);
  const cornerMag = (q        ) => reflProfile(q) / Math.max(q, qMin);
  let peak = 1e-6;
  for (let i = 0; i <= 1000; i++) peak = Math.max(peak, cornerMag(i / 1000));

  /** Fresnel + total internal reflection at a point; `D` is depth inwards. */
  const weight = (ex        , ey        , gx        , gy        , D        ) => {
    const sN = Math.min(1, D / band);
    const c = 1 - sN;
    const slope = sN >= 1 ? 0 : c / Math.max(0.025, Math.sqrt(1 - c * c));
    const n = norm3([gx * slope, gy * slope, 1]);
    const v = norm3([w / 2 - ex, h / 2 - ey, eyeZ]);
    const cosT = Math.min(1, Math.max(0, dot3(n, v)));
    const fres = R0 + (1 - R0) * Math.pow(1 - cosT, 5);

    let tir = 1;
    const into = refract3([-v[0], -v[1], -v[2]], n, 1 / IOR);
    if (into) tir = Math.min(1, Math.max(0, (Math.hypot(into[0], into[1]) - SIN_CRIT * 0.94) / (SIN_CRIT * 0.12)));

    // Nothing in the outermost ring: there the edge layers own the look.
    const inner =
      D <= rimW ? 0 : fadeEnd > rimW ? REFL_INNER * (1 - smootherstep((D - rimW) / (fadeEnd - rimW))) : 0;
    return Math.min(1, Math.max(REFL_FLOOR, fres + (1 - fres) * tir) * strength * inner);
  };

  const maskReach = Math.max(2, Math.floor(short / 2));

  const edgeDefs = {
    top: { gx: 0, gy: -1, at: (D        ) => [w / 2, D]          },
    bottom: { gx: 0, gy: 1, at: (D        ) => [w / 2, h - D]          },
    left: { gx: -1, gy: 0, at: (D        ) => [D, h / 2]          },
    right: { gx: 1, gy: 0, at: (D        ) => [w - D, h / 2]          },
  };

  const maskEdge = (key      ) => {
    const def = edgeDefs[key];
    const flip = key === "bottom" || key === "right";
    const vertical = key === "top" || key === "bottom";
    return maskPng(vertical ? 1 : LINE_TEX, vertical ? LINE_TEX : 1, (x, y) => {
      const t = ((vertical ? y : x) + 0.5) / LINE_TEX;
      const f = flip ? 1 - t : t;
      const [ex, ey] = def.at(f * maskReach);
      return weight(ex, ey, def.gx, def.gy, f * maskReach);
    });
  };

  const maskDefs = {
    tl: { a0: Math.PI, cx: R, cy: R, ecx: R, ecy: R },
    tr: { a0: -Math.PI / 2, cx: 0, cy: R, ecx: w - R, ecy: R },
    br: { a0: 0, cx: 0, cy: 0, ecx: w - R, ecy: h - R },
    bl: { a0: Math.PI / 2, cx: R, cy: 0, ecx: R, ecy: h - R },
  };

  const maskCorner = (key        ) => {
    const def = maskDefs[key];
    const wedgeStops             = [];
    for (let k = 0; k < WEDGES; k++) {
      const th = def.a0 + (k / (WEDGES - 1)) * (Math.PI / 2);
      const gx = Math.cos(th);
      const gy = Math.sin(th);
      const stops           = [];
      for (let i = 0; i <= CSTOPS; i++) {
        const rho = cornerAt(i) * R;
        stops.push(weight(def.ecx + gx * rho, def.ecy + gy * rho, gx, gy, R - rho));
      }
      wedgeStops.push(stops);
    }
    const n = Math.max(8, Math.min(128, Math.ceil(R * 2)));
    return maskPng(n, n, (x, y) => {
      const dx = ((x + 0.5) / n) * R - def.cx;
      const dy = ((y + 0.5) / n) * R - def.cy;
      const rho = Math.hypot(dx, dy);
      if (rho >= R) return 0;
      let t = Math.atan2(dy, dx) - def.a0;
      t = ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      if (t > Math.PI / 2) t = t > Math.PI + Math.PI / 4 ? 0 : Math.PI / 2;
      const stops = wedgeStops[Math.round((t / (Math.PI / 2)) * (WEDGES - 1))];
      const f = rho / R;
      let i = 0;
      while (i < CSTOPS - 1 && cornerAt(i + 1) < f) i++;
      const f0 = cornerAt(i);
      const f1 = cornerAt(i + 1);
      const u = f1 > f0 ? Math.min(1, Math.max(0, (f - f0) / (f1 - f0))) : 0;
      return stops[i] + (stops[i + 1] - stops[i]) * u;
    });
  };

  // Same decomposition as the refraction, but pointing OUTWARDS, with each
  // side's compression baked into its tiles.
  const reach = tileReach(R, short);
  const kEdge = { top: kT, right: kR, bottom: kB, left: kL };
  const offEdge = (key      ) => {
    const sign = key === "top" || key === "left" ? -1 : 1;
    return edgeTile(key, reach, R, (q) => 128 + sign * ((kEdge[key] * reflProfile(q)) / peak) * 127.5);
  };

  const centers = cornerCenters(R);
  const offMag = (q        ) => (cornerMag(q) / peak) * 255;
  const offDir = (axis      ) => (key        ) => {
    const c = centers[key][axis === "x" ? 0 : 1];
    const k = axis === "x" ? (key === "tl" || key === "bl" ? kL : kR) : key === "tl" || key === "tr" ? kT : kB;
    return productTile(key, offMag, axis, (p) => (0.5 + (0.5 * k * (p - c)) / R) * 255, R);
  };

  return {
    slice: { r: R, reach, img: { top: offEdge("top"), right: offEdge("right"), bottom: offEdge("bottom"), left: offEdge("left") } },
    prod: { x: perCorner(offDir("x")), y: perCorner(offDir("y")) },
    mask: {
      r: R,
      reach: maskReach,
      img: {
        ...perCorner(maskCorner),
        top: maskEdge("top"),
        right: maskEdge("right"),
        bottom: maskEdge("bottom"),
        left: maskEdge("left"),
      },
    },
    pad,
    scale: 2 * peak * R,
    blur: Math.max(REFL_BLUR, ((2 * peak * R) / 255) * REFL_BLUR_PER_STEP),
  };
}

/* --- Edge lighting --------------------------------------------------------

   Two complementary conic gradients (glint + rim = 1 everywhere) that pick
   which part of the edge is lit. Lighting follows the surface NORMAL, so the
   angles are warped by the aspect ratio: on a wide pill the long edges take a
   wider angular range. 0.4 is a compromise between following the shape (2)
   and keeping all four transitions equally soft (0). */

const ARC_PEAK = 45;
const ARC_SHAPE = 0.4;
const ARC_STEP = 3;
const ARC_CACHE = new Map                                        ();

function buildBevelArcs(width        , height        ) {
  const w = Math.round(width);
  const h = Math.round(height);
  const key = `${w}:${h}`;
  const hit = ARC_CACHE.get(key);
  if (hit) return hit;

  const ax = 1 / Math.pow(Math.max(1, w) / 2, ARC_SHAPE);
  const by = 1 / Math.pow(Math.max(1, h) / 2, ARC_SHAPE);
  const glint = (deg        ) => {
    const r = (deg * Math.PI) / 180;
    const n = ((Math.atan2(Math.sin(r) * ax, Math.cos(r) * by) * 180) / Math.PI + 360) % 360;
    return (1 + Math.cos((2 * (n - ARC_PEAK) * Math.PI) / 180)) / 2;
  };
  const stop = (v        , deg        ) =>
    `${v >= 0.9995 ? "#000" : v <= 0.0005 ? "transparent" : `rgba(0,0,0,${+v.toFixed(3)})`} ${deg}deg`;
  const build = (fn                         ) => {
    const parts = ["from 0deg"];
    for (let deg = 0; deg <= 360; deg += ARC_STEP) parts.push(stop(fn(deg), deg));
    return `conic-gradient(${parts.join(",")})`;
  };

  const res = { glint: build(glint), rim: build((deg) => 1 - glint(deg)) };
  if (ARC_CACHE.size >= 48) ARC_CACHE.delete(ARC_CACHE.keys().next().value          );
  ARC_CACHE.set(key, res);
  return res;
}



























/* Rebake only when the short side moves clearly away from the baked one.
   Down is generous (a larger map laid into a smaller box IS the smaller
   shape) and waits until the size settles, so a quick overshoot never swaps
   an href mid-animation. Up is tight, because there the tiles get stretched. */
const BAKE_SLACK_DOWN = 12;
const BAKE_SLACK_UP = 3;
const BAKE_SETTLE_MS = 650;
/** Free space around the element is measured in steps of this many px. */
const AVAIL_STEP = 8;
/** Filter region margin around the box. */
const REGION = 2;
/* Least time between two redraws of the glass. Scroll events come once per
   frame; 13 ms skips every other one at 120 Hz and none at 60 Hz. The glass
   then trails the page by one frame at most, which is not visible in
   motion, and its GPU work is halved just where the frames are shortest.
   A frame that arrives late is a dropped frame, the GPU did not make it: for
   a moment the gap grows, to 25 ms after one dropped frame, 50 ms after
   three in a row. Fast scrolling hides the lag that costs. */
const TICK_GAP_MS = [13, 25, 50];
const TICK_HOLD_MS = 600;
/** A frame this long after the last one is a pause, not a dropped frame. */
const TICK_PAUSE_MS = 120;
/* Resolution of the precomputed fields, relative to CSS pixels. Every image
   in a backdrop filter is copied to the compositor with every frame, so the
   fields are kept small: they are smooth, and the reflection's is blurred
   afterwards anyway. */
/** Resolution of the baked masks (the ring, the reflection's mask). The
 *  fields pick theirs by shape and size: fieldScales in maps.ts. */
const FIELD_SCALE = 0.5;
/** What `promote: true` lifts into a layer of its own. */
const PROMOTE_DEFAULT = "main";

const REFR_CACHE = new Map                       ();
function cachedRefraction(short        , radius        ) {
  const key = `${short}|${radius}`;
  let map = REFR_CACHE.get(key);
  if (!map) {
    map = buildRefraction(short, radius);
    if (REFR_CACHE.size >= 96) REFR_CACHE.delete(REFR_CACHE.keys().next().value          );
    REFR_CACHE.set(key, map);
  }
  return map;
}

/* Only Chromium runs url() filters inside backdrop-filter. Safari drops the
   whole declaration, blur included, so everyone else gets frosted glass
   without refraction. navigator.userAgentData exists in Chromium only. */
const SVG_BACKDROP = typeof navigator !== "undefined" && "userAgentData" in navigator;

/** False where the glass falls back to frosted glass without refraction. */
const supportsRefraction = SVG_BACKDROP;

/* Whether CSS anchor positioning can keep the covers on the host. It then
   does so in the browser itself, on every frame and however the host moves:
   a resize, a scroll, a transition, an animated translate. Only where
   anchor() also follows the host's transforms, though: browsers differ on
   that (Chrome 144+ and Safari 27+ do, Safari 26 and Firefox do not), and
   one that ignores them would leave the covers behind a translated host.
   Probed once rather than read from a version number. */
let anchorProbe                     ;
const anchorsFollowHost = () => {
  if (anchorProbe !== undefined) return anchorProbe;
  anchorProbe = false;
  if (typeof CSS === "undefined" || !CSS.supports("anchor-name", "--lg") || !CSS.supports("top", "anchor(top)"))
    return anchorProbe;
  const hidden = "position:fixed;visibility:hidden;pointer-events:none;";
  const a = document.createElement("div");
  const b = document.createElement("div");
  a.style.cssText = `${hidden}top:0;left:0;width:10px;height:10px;anchor-name:--lg-probe;translate:0 7px`;
  b.style.cssText =
    `${hidden}position-anchor:--lg-probe;top:anchor(top);left:anchor(left);` +
    "width:anchor-size(width);height:anchor-size(height)";
  document.body.append(a, b);
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  anchorProbe = Math.abs(ra.top - rb.top) < 0.5 && Math.abs(ra.width - rb.width) < 0.5;
  a.remove();
  b.remove();
  return anchorProbe;
};

const SVG_NS = "http://www.w3.org/2000/svg";

function el                                      (parent      , tag   , attrs                                  = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent.appendChild(node);
  return node;
}

function layer(parent      , cls        ) {
  const node = document.createElement("span");
  node.className = cls;
  node.setAttribute("aria-hidden", "true");
  parent.appendChild(node);
  return node;
}

/* Writing an SVG attribute, even to the same value, invalidates the filter
   and re-filters the backdrop. During a resize most values do not change
   (corners keep their size, only the edges grow), so compare first. */
const setAttr = (node         , name        , value                 ) => {
  const next = String(value);
  if (node.getAttribute(name) !== next) node.setAttribute(name, next);
};

const setRect = (node         , r           ) => {
  setAttr(node, "x", r.x);
  setAttr(node, "y", r.y);
  setAttr(node, "width", r.w);
  setAttr(node, "height", r.h);
};

const setStyle = (node             , name        , value        ) => {
  if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
};

const setBackdrop = (node             , value        ) => {
  setStyle(node, "backdrop-filter", value);
  setStyle(node, "-webkit-backdrop-filter", value);
};

/** One displacement field (x and y as separate grey images) for a nine-slice. */





function buildField(filter                  , p        )        {
  el(filter, "feFlood", { "flood-color": "rgb(128,128,128)", result: `${p}base` });
  const edges                 = {};
  for (const slot of EDGES)
    edges[slot] = el(filter, "feImage", { preserveAspectRatio: "none", result: `${p}${slot}` });
  const corners = {}                    ;
  for (const axis of ["x", "y"]         ) {
    for (const c of CORNERS)
      corners[`${axis}${c}`] = el(filter, "feImage", { preserveAspectRatio: "none", result: `${p}c${axis}${c}` });
    const merge = el(filter, "feMerge", { result: `${p}${axis}` });
    el(merge, "feMergeNode", { in: `${p}base` });
    for (const c of CORNERS) el(merge, "feMergeNode", { in: `${p}c${axis}${c}` });
    for (const slot of axis === "x" ? ["left", "right"] : ["top", "bottom"]) el(merge, "feMergeNode", { in: `${p}${slot}` });
  }
  return { edges, corners };
}

/** Grey x and y become one coloured map only at the very end (see maps.ts). */
function packField(filter                  , x        , y        , out        ) {
  el(filter, "feColorMatrix", { in: y, type: "matrix", values: PACK_Y, result: `${out}ya` });
  el(filter, "feComposite", { in: x, in2: `${out}ya`, operator: "in", result: `${out}xy` });
  el(filter, "feColorMatrix", { in: `${out}xy`, type: "matrix", values: UNPACK, result: out });
  return el(filter, "feDisplacementMap", {
    in: "SourceGraphic",
    in2: out,
    xChannelSelector: "R",
    yChannelSelector: "G",
    result: "bent",
  });
}

function setFieldImages(field       , map                                                              ) {
  for (const slot of EDGES) setAttr(field.edges[slot] , "href", map.slice.img[slot] );
  for (const axis of ["x", "y"]         )
    for (const c of CORNERS) setAttr(field.corners[`${axis}${c}`], "href", map.prod[axis][c]);
}

function layField(field       , tiles       , w        , h        , ox = 0, oy = 0) {
  for (const slot of EDGES) setRect(field.edges[slot] , sliceRect(slot, w, h, tiles.r, tiles.reach, ox, oy));
  for (const c of CORNERS) {
    const rect = sliceRect(c, w, h, tiles.r, tiles.reach, ox, oy);
    setRect(field.corners[`x${c}`], rect);
    setRect(field.corners[`y${c}`], rect);
  }
}

/* --- Precomputed fields ---------------------------------------------------

   The displacement field only depends on the size, yet the nine-slice graph
   puts it together from some 35 primitives on every frame, and on a large
   element that is most of the glass's GPU time. Under load such a frame
   misses its deadline and Chromium shows it half drawn: the glass flickers.
   So once the size has settled, the finished x and y fields are rendered
   into two grey images, and a copy of the filter reads those instead of
   building them: the same pixels from a handful of primitives. The
   reflection's mask goes the same way. Grey, not packed colour, for the P3
   reason in maps.ts. */



const boxOf = (f                  )      => ({
  x: +f.getAttribute("x") ,
  y: +f.getAttribute("y") ,
  width: +f.getAttribute("width") ,
  height: +f.getAttribute("height") ,
});

/** Renders the output of a filter that reads no backdrop, over `box`, into a PNG. */
async function renderFilter(f                  , box     , scale        ) {
  const { x, y, width: w, height: h } = box;
  f.id = "f";
  const svg =
    // Rendered at full size and scaled down by the canvas: where two tiles
    // meet, a seam rendered small would stay as a visible line.
    `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">` +
    `${f.outerHTML}<rect x="${x}" y="${y}" width="${w}" height="${h}" filter="url(#f)"/></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  // onload, not decode(): decode() can hang on SVG images.
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d") .drawImage(img, 0, 0, canvas.width, canvas.height);
  return decoded(canvas.toDataURL("image/png"));
}

/** Resolves once `url` is decoded, so the first frame that uses it has the image. */
async function decoded(url        ) {
  await new Promise((resolve, reject) => {
    const check = new Image();
    check.onload = resolve;
    check.onerror = reject;
    check.src = url;
  });
  return url;
}

/** Renders the field `out` of a live filter over `box` into a grey PNG at `scale`. */
function renderField(live                  , out        , cut        , box     , scale        ) {
  const f = live.cloneNode(true)                    ;
  // Everything from the packing step on reads the backdrop; drop it and end
  // the graph with the field itself.
  const from = f.querySelector(`[result="${cut}"]`);
  while (from?.nextSibling) from.nextSibling.remove();
  from?.remove();
  el(el(f, "feMerge"), "feMergeNode", { in: out });
  return renderFilter(f, box, scale);
}

/** Two grey field images of the same size as one packed grey + alpha PNG. */
async function packImages(xUrl        , yUrl        ) {
  const read = async (url        ) => {
    const img = new Image();
    img.src = url;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
    });
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d") ;
    g.drawImage(img, 0, 0);
    // Opaque grey: read back exactly, R is the value.
    const d = g.getImageData(0, 0, c.width, c.height).data;
    return { w: c.width, h: c.height, v: Uint8Array.from({ length: c.width * c.height }, (_, k) => d[4 * k] ) };
  };
  const [x, y] = await Promise.all([read(xUrl), read(yUrl)]);
  return decoded(packedFieldPng(x.w, x.h, x.v, y.v));
}

const image = (attrs                                 ) => {
  const node = document.createElementNS(SVG_NS, "feImage");
  for (const [k, v] of Object.entries({ preserveAspectRatio: "none", ...attrs })) node.setAttribute(k, String(v));
  return node;
};

/** A static mask: the primitives that make it, and the box it covers. */












/**
 * A copy of `live` that starts after its packing step (`cut` and the
 * composite after it) and reads the packed field from one image: one copy
 * per frame instead of two, and two primitives less. With `mask`, that mask
 * too comes from one image instead of its parts. Replaces an earlier copy
 * with the same id.
 */
/** Renders a static mask of `live` (its parts alone) over its box into a PNG. */
function renderMask(live                  , mask          ) {
  const names = [...mask.parts, mask.result];
  const f = live.cloneNode(true)                    ;
  for (const n of [...f.children]) if (!names.includes(n.getAttribute("result") ?? "")) n.remove();
  return renderFilter(f, mask.box, mask.scale);
}

async function bakeFilter(live                  , xOut        , yOut        , cut        , scale        , { box = boxOf(live), mask, fields }              = {}) {
  const isMask = (n         ) => !!mask && [...mask.parts, mask.result].includes(n.getAttribute("result") ?? "");
  const [xyUrl, maskUrl] = await Promise.all([
    fields ? decoded(fields.xy) : Promise.all([renderField(live, xOut, cut, box, scale), renderField(live, yOut, cut, box, scale)]).then(([x, y]) => packImages(x, y)),
    mask ? renderMask(live, mask) : "",
  ]);
  const f = live.cloneNode(true)                    ;
  f.id = `${live.id}-baked`;
  const from = f.querySelector(`[result="${cut}"]`) ;
  while (from.previousSibling) from.previousSibling.remove();
  // The image is what the packing makes: drop it, up to the matrix that
  // reads its result.
  const packed = from.nextElementSibling .getAttribute("result") ;
  from.nextElementSibling .remove();
  from.replaceWith(image({ ...box, result: packed, href: xyUrl }));
  if (mask) {
    const parts = [...f.children].filter(isMask);
    parts[parts.length - 1] .after(image({ ...mask.box, result: mask.result, href: maskUrl }));
    for (const n of parts) n.remove();
  }
  document.getElementById(f.id)?.remove();
  live.after(f);
  return f.id;
}

/**
 * The ring an edge layer's mask cuts, as one SVG image in device pixels:
 * opaque up to `rimW` in from the outline, transparent from `fade` on. The
 * same four side and four corner gradients as the CSS mask, but every piece
 * boundary lies on a whole pixel and is drawn crisp, so neighbouring pieces
 * neither leave a gap nor overlap.
 */
function ringMask(w        , h        , r        , rimW        , fade        , dpr        ) {
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  const sx = W / w;
  const sy = H / h;
  const R = Math.min(r, w / 2, h / 2);
  const d = Math.max(0.01, Math.min(fade, R));
  const s = Math.min(1, rimW / d);
  const bx = Math.min(Math.floor(W / 2), Math.round(R * sx));
  const by = Math.min(Math.floor(H / 2), Math.round(R * sy));
  const hx = Math.floor(W / 2);
  const hy = Math.floor(H / 2);
  const stops = (a        , b        ) =>
    `<stop offset="${a}" stop-opacity="${a === s ? 1 : 0}"/><stop offset="${b}" stop-opacity="${b === s ? 1 : 0}"/>`;
  const linear = (id        , x1        , y1        , x2        , y2        ) =>
    `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops(s, 1)}</linearGradient>`;
  // Radial: transparent at depth `fade`, opaque from `rimW`, opaque beyond
  // the arc too (pad), like the CSS gradient: the host's outline cuts there.
  const radial = (id        , cx        , cy        ) =>
    `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${R * sx}" gradientTransform="translate(${cx} ${cy}) scale(1 ${sy / sx}) translate(${-cx} ${-cy})">` +
    `<stop offset="${(R - d) / R}" stop-opacity="0"/><stop offset="${(R - Math.min(rimW, d)) / R}" stop-opacity="1"/></radialGradient>`;
  const rect = (x        , y        , rw        , rh        , fill        ) =>
    rw > 0 && rh > 0 ? `<rect x="${x}" y="${y}" width="${rw}" height="${rh}" fill="url(#${fill})"/>` : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges"><defs>` +
    linear("t", 0, 0, 0, d * sy) +
    linear("b", 0, H, 0, H - d * sy) +
    linear("l", 0, 0, d * sx, 0) +
    linear("r", W, 0, W - d * sx, 0) +
    radial("ctl", R * sx, R * sy) +
    radial("ctr", W - R * sx, R * sy) +
    radial("cbr", W - R * sx, H - R * sy) +
    radial("cbl", R * sx, H - R * sy) +
    `</defs>` +
    rect(bx, 0, W - 2 * bx, hy, "t") +
    rect(bx, hy, W - 2 * bx, H - hy, "b") +
    rect(0, by, hx, H - 2 * by, "l") +
    rect(hx, by, W - hx, H - 2 * by, "r") +
    rect(0, 0, bx, by, "ctl") +
    rect(W - bx, 0, bx, by, "ctr") +
    rect(W - bx, H - by, bx, by, "cbr") +
    rect(0, H - by, bx, by, "cbl") +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The ring widths an edge layer resolves its CSS to, in CSS px. */
function ringWidths(layerEl             ) {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;left:0;top:0;width:var(--w);height:var(--d);visibility:hidden";
  layerEl.append(probe);
  const r = probe.getBoundingClientRect();
  probe.remove();
  return { rimW: r.width, fade: r.height };
}

let instances = 0;

/**
 * Turns `host` into liquid glass. The host keeps its own content; the glass
 * layers are inserted in front of it and everything else is raised above
 * them. Size changes of the host are followed automatically.
 */
function createLiquidGlass(host             , options                     = {}) {
  const {
    radius = 30,
    rim = 1.3,
    blur = 2.5,
    saturate = 1.1,
    reflect = true,
    reflectStrength = 2.5,
    promote = true,
  } = options;
  const uid = ++instances;
  if (promote && !document.getElementById("lg-promote")) {
    const st = document.createElement("style");
    st.id = "lg-promote";
    st.textContent = `${promote === true ? PROMOTE_DEFAULT : promote} { will-change: transform }`;
    document.head.append(st);
  }
  const refractId = `lg-refract-${uid}`;
  const reflectId = `lg-reflect-${uid}`;

  host.classList.add("lg-host");
  host.style.borderRadius = `${radius}px`;

  const root = document.createDocumentFragment();

  /* --- The two filters, as real SVG in the document ---------------------- */

  const defs = el(root, "svg", { class: "lg-defs", width: 0, height: 0, "aria-hidden": "true" });

  const refrFilter = el(defs, "filter", {
    id: refractId,
    filterUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
    x: -REGION,
    y: -REGION,
  });
  const refrField = buildField(refrFilter, "r");

  // Tilt: magnitude tiles times a sign field (+1 left, ramp over the straight
  // run, -1 right), added onto the x field with a strength that follows the
  // length of the straight run.
  el(refrFilter, "feFlood", { "flood-color": "rgb(128,128,128)", result: "tbase" });
  const tiltTiles                                           = {};
  for (const slot of SLOTS) tiltTiles[slot] = el(refrFilter, "feImage", { preserveAspectRatio: "none", result: `t${slot}` });
  const tmag = el(refrFilter, "feMerge", { result: "tmag" });
  el(tmag, "feMergeNode", { in: "tbase" });
  for (const slot of SLOTS) el(tmag, "feMergeNode", { in: `t${slot}` });
  el(refrFilter, "feFlood", { "flood-color": "rgb(255,255,255)", result: "sbase" });
  const tiltRamp = el(refrFilter, "feImage", { preserveAspectRatio: "none", y: 0, result: "sramp" });
  const sfield = el(refrFilter, "feMerge", { result: "sfield" });
  el(sfield, "feMergeNode", { in: "sbase" });
  el(sfield, "feMergeNode", { in: "sramp" });
  el(refrFilter, "feComposite", { in: "tmag", in2: "sfield", operator: "arithmetic", ...TILT_MULTIPLY, result: "tvec" });
  const tiltAdd = el(refrFilter, "feComposite", { in: "rx", in2: "tvec", operator: "arithmetic", k1: 0, k2: 1, result: "rxt" });
  const refrDisp = packField(refrFilter, "rxt", "ry", "rmap");
  // The displacement is the last step. A fold band after it (a 1.5px blur
  // of the bent picture laid over the sharp one where the field squeezes
  // it, four primitives and an image) changed nothing visible under the
  // frost blur, and in Chrome its passes were the largest single cost of
  // the glass, the one that cut the page off in fast flings. Gone.

  const reflFilter = el(defs, "filter", {
    id: reflectId,
    filterUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
    x: -REGION,
    y: -REGION,
  });
  const reflField = buildField(reflFilter, "f");
  // Everything from here on only has to cover the outline (plus the blur's
  // reach): the region is the whole overhang, which the mirror reads from,
  // but a primitive's output is drawn at the size of its subregion, and
  // these are the expensive ones. sync() keeps them to the box.
  const reflTailFrom = reflFilter.children.length;
  const reflDisp = packField(reflFilter, "fx", "fy", "fmap");
  // A curved mirror compresses its image and loses angular resolution.
  const reflBlur = el(reflFilter, "feGaussianBlur", { in: "bent", result: "fsoft" });
  // Cut back to the shape here, not with a CSS mask: a mask is rasterised
  // like content, and under load Chromium draws frames before it is, which
  // drops the whole reflection for that frame. Where the filter leaves
  // transparency, the page shows through unchanged.
  const reflMask                                           = {};
  for (const slot of SLOTS) reflMask[slot] = el(reflFilter, "feImage", { preserveAspectRatio: "none", result: `fm${slot}` });
  const reflMaskMerge = el(reflFilter, "feMerge", { result: "fmask" });
  for (const slot of SLOTS) el(reflMaskMerge, "feMergeNode", { in: `fm${slot}` });
  el(reflFilter, "feComposite", { in: "fsoft", in2: "fmask", operator: "in" });

  /* --- The layers ---------------------------------------------------------

     Siblings, not nested: an element with backdrop-filter is a backdrop root,
     so a child of it would only see its parent, not the page. Order matters,
     a backdrop-filter sees what was painted before it. The reflection comes
     first so its backdrop is the page only (not the shadow and caustic below
     the pill); z-index lifts it above the pane when painting. */

  const reflectLayer = layer(root, "lg-layer lg-reflect");
  reflectLayer.hidden = true;
  const causticWrap = layer(root, "lg-layer lg-caustic");
  layer(causticWrap, "lg-caustic-ring");
  const pane = layer(root, "lg-layer lg-pane");
  const fold = layer(root, "lg-layer lg-edge lg-fold");
  const glint = layer(root, "lg-layer lg-edge lg-glint");
  const rimLayer = layer(root, "lg-layer lg-edge lg-rim");
  host.prepend(root);

  // The covers are siblings, so nothing ties them to the host's position.
  // Where the browser can (see anchorsFollowHost), CSS anchor positioning
  // does: it keeps them on the host on every frame, however the host moves.
  // Everywhere else place() lays them out in px. The host keeps any
  // anchor-name it already has.
  const anchorName = `--lg-host-${uid}`;
  const ownAnchor = host.style.getPropertyValue("anchor-name");
  const anchors = anchorsFollowHost();
  if (anchors) {
    const given = getComputedStyle(host).getPropertyValue("anchor-name").trim();
    host.style.setProperty("anchor-name", given && given !== "none" ? `${given}, ${anchorName}` : anchorName);
  }
  /** Covers the browser keeps on the host. One found elsewhere (see place)
   *  leaves this set for good and is laid out in px. */
  const anchored = new Set             ();
  const anchorTo = (c             ) => {
    c.style.setProperty("position-anchor", anchorName);
    c.style.setProperty("left", "anchor(left)");
    c.style.setProperty("top", "anchor(top)");
    c.style.setProperty("width", "anchor-size(width)");
    c.style.setProperty("height", "anchor-size(height)");
    anchored.add(c);
  };

  // The two layers that differ most between light and dark: a sibling right
  // after the host, not a layer inside it, so they can be crossfaded without
  // touching the glass (addCover). A paint change inside the host repaints
  // the glass, and doing that on every frame flickers. Above everything the
  // host draws, content included.
  const makeCover = () => {
    const c = document.createElement("div");
    c.className = "lg-cover";
    c.setAttribute("aria-hidden", "true");
    c.style.position = "absolute";
    layer(c, "lg-layer lg-edge lg-spec");
    layer(c, "lg-layer lg-underlay");
    if (anchors) anchorTo(c);
    return c;
  };
  const cover = makeCover();
  const covers = [cover];
  host.after(cover);

  // A near-invisible fill right under the glass; refresh() changes it so
  // Chromium redraws the glass (see refresh below). It is page content, a
  // sibling before the host, not a layer inside it: a change inside the host
  // repaints the host's own layers, and that flickered. Being before the
  // host, it cannot anchor to it (an anchor has to come first), so place()
  // always lays it out.
  const tick = document.createElement("span");
  tick.className = "lg-tick";
  tick.setAttribute("aria-hidden", "true");
  // Out of the flow from the start, so it never becomes a flex or grid item.
  tick.style.position = "absolute";
  host.before(tick);

  /** Whether an anchored cover really sits on the host (r: the host's box). */
  const onHost = (el             , r         ) => {
    // Nothing to compare while the host or the cover is not rendered.
    if (!host.getClientRects().length || !el.getClientRects().length) return true;
    const c = el.getBoundingClientRect();
    return (
      Math.abs(c.left - r.left) < 1 &&
      Math.abs(c.top - r.top) < 1 &&
      Math.abs(c.width - r.width) < 1 &&
      Math.abs(c.height - r.height) < 1
    );
  };

  /** Lays the fill and the covers onto the host. Ignores transforms, except
   *  on a cover the browser keeps on the host: that one follows them. */
  const place = () => {
    const cs = getComputedStyle(host);
    const fixed = cs.position === "fixed";
    const r = host.getBoundingClientRect();
    // Unrounded, unlike offsetLeft/offsetTop: a pixel off shows at the edge.
    const o = fixed ? { left: 0, top: 0 } : (host.offsetParent ?? document.body).getBoundingClientRect();
    // Without the host's own translate: give the fill (and covers laid out in
    // px) the same one (an animated translate, say) and they move along.
    const [tx = 0, ty = 0] = cs.translate === "none" ? [] : cs.translate.split(" ").map(parseFloat);
    for (const el of [tick, ...covers]) {
      setStyle(el, "position", fixed ? "fixed" : "absolute");
      if (anchored.has(el)) {
        if (onHost(el, r)) continue;
        // Not on the host after all: a cover given the host's translate
        // itself (the way to follow one before anchoring), or appended to a
        // parent where it cannot anchor. Laid out in px from here on.
        el.style.removeProperty("position-anchor");
        anchored.delete(el);
      }
      setStyle(el, "left", `${r.left - o.left - tx}px`);
      setStyle(el, "top", `${r.top - o.top - ty}px`);
      setStyle(el, "width", `${r.width}px`);
      setStyle(el, "height", `${r.height}px`);
    }
    // A cover is not a child, so it inherits nothing from the host.
    for (const c of covers) {
      setStyle(c, "z-index", cs.zIndex);
      setStyle(c, "border-radius", cs.borderRadius);
      for (const name of ["--lg-r", "--lg-s", "--lg-rim-w", "--lg-rim-fade"]) {
        const v = cs.getPropertyValue(name);
        if (v) setStyle(c, name, v);
        else c.style.removeProperty(name);
      }
    }
  };

  // Edge layers only change exposure, they never displace -- displacing in
  // more than one layer drags image parts to places they do not belong.
  // Set inline: CSS minifiers like to merge or drop backdrop-filter when the
  // prefixed and unprefixed versions sit next to each other.
  const bevel = (prop        , exposure        , sat        ) =>
    `brightness(var(--lg-${prop}-exp, ${exposure})) saturate(var(--lg-${prop}-sat, ${sat}))`;
  setBackdrop(fold, "brightness(var(--lg-fold-exp, 1.08)) saturate(var(--lg-fold-sat, 1.3))");
  fold.style.setProperty("--lg-fold-k", String(REFR_FOLD_DEPTH));
  setBackdrop(glint, bevel("glint", 1.35, 3.1));
  setBackdrop(rimLayer, bevel("rim", 0.84, 2.2));

  const frost = `${blur > 0 ? ` blur(${blur}px)` : ""} saturate(${saturate})`;
  const setPane = (v        ) => setBackdrop(pane, v);
  const setRefl = (v        ) => setBackdrop(reflectLayer, v);
  setPane(frost.trim());

  /* --- State --------------------------------------------------------------- */

  let w = 0;
  let h = 0;
  let baked = 0;
  let refr                       = null;
  let refl                       = null;
  let reflSize = { w: 0, h: 0 };
  let avail                      = null;
  let bakeTimer = 0;
  let viewTimer = 0;
  let fieldTimer = 0;
  // What the baked refraction and reflection in use were baked for; the
  // two are baked apart, so a new overhang (the reflection alone) leaves
  // the pane's baked filter in place.
  let refrKey = "";
  let reflKey = "";
  let pendRefr = false;
  let pendRefl = false;
  let bakedOnce = false;
  let lastSpot = "";

  const measureAvail = ()               => {
    const r = host.getBoundingClientRect();
    const q = (v        ) => Math.max(0, Math.floor(v / AVAIL_STEP) * AVAIL_STEP);
    return [q(r.top), q(innerWidth - r.right), q(innerHeight - r.bottom), q(r.left)];
  };

  /** Lays every tile into the current box. Never bakes. */
  const sync = () => {
    host.style.setProperty("--lg-r", `${Math.max(0.01, Math.min(radius, w / 2, h / 2))}px`);

    if (refr) {
      layField(refrField, refr.slice, w, h);
      for (const slot of SLOTS) setRect(tiltTiles[slot] , sliceRect(slot, w, h, refr.tilt.r, refr.tilt.reach));
      const r = Math.max(0.01, Math.min(refr.slice.r, w / 2, h / 2));
      setAttr(tiltRamp, "x", r);
      setAttr(tiltRamp, "width", Math.max(0.01, w - 2 * r));
      setAttr(tiltRamp, "height", h);
      const g = tiltGain(refr, w, h);
      setAttr(tiltAdd, "k3", g);
      setAttr(tiltAdd, "k4", -g / 2);
      setAttr(refrDisp, "scale", refractionScale(refr, w, h));
      setAttr(refrFilter, "width", w + REGION * 2);
      setAttr(refrFilter, "height", h + REGION * 2);
    }

    if (refl) {
      const [pt, pr, pb, pl] = refl.pad;
      layField(reflField, refl.slice, w, h, pl, pt);
      setAttr(reflDisp, "scale", reflectionScale(refl, w, h));
      setAttr(reflFilter, "width", w + pl + pr + REGION * 2);
      setAttr(reflFilter, "height", h + pt + pb + REGION * 2);
      const m = Math.ceil(3 * refl.blur) + REGION;
      for (let i = reflTailFrom; i < reflFilter.children.length; i++)
        setRect(reflFilter.children[i] , { x: pl - m, y: pt - m, w: w + 2 * m, h: h + 2 * m });
      for (const slot of SLOTS) {
        const r = sliceRect(slot, w, h, refl.mask.r, refl.mask.reach, pl, pt);
        // A pill has no straight sides: their tiles shrink to 0.01px, but
        // an image is drawn at least a pixel wide, as a seam. Zero size
        // disables the primitive.
        setRect(reflMask[slot] , r.w < 0.5 || r.h < 0.5 ? { ...r, w: 0, h: 0 } : r);
      }
    }

    place();
    const arcs = buildBevelArcs(w, h);
    setStyle(glint, "--lg-arc-glint", arcs.glint);
    for (const c of covers) setStyle(c.querySelector             (".lg-spec") , "--lg-arc-glint", arcs.glint);
    setStyle(rimLayer, "--lg-arc-rim", arcs.rim);
    scheduleFields();
  };

  /* Ring masks follow the same rule as the fields: CSS tiles while the size
     moves (a new image every frame would not be rasterised in time), one
     image per edge layer once it settles. */
  let ringKey = "";
  const edgeLayers = () => [fold, glint, rimLayer, ...covers.map((c) => c.querySelector             (".lg-spec") )];
  const clearRings = () => {
    if (!ringKey) return;
    ringKey = "";
    for (const e of edgeLayers()) e.removeAttribute("data-ring");
  };
  const applyRings = async () => {
    const key = `${w}x${h}@${devicePixelRatio}`;
    if (key === ringKey) return;
    const r = Math.max(0.01, Math.min(radius, w / 2, h / 2));
    const jobs = edgeLayers().map(async (e) => {
      const { rimW, fade } = ringWidths(e);
      return { e, url: await decoded(ringMask(w, h, r, rimW, fade, devicePixelRatio)) };
    });
    const done = await Promise.all(jobs);
    if (`${w}x${h}@${devicePixelRatio}` !== key) return;
    ringKey = key;
    for (const { e, url } of done) {
      setStyle(e, "--lg-ring", `url("${url}")`);
      e.setAttribute("data-ring", "");
    }
  };

  /* Live graph while the size moves, precomputed fields once it settles.
     The first bake goes at once: until it lands, the glass costs its live
     graphs (some 70 primitives and their tile images). Later changes wait
     a moment, so a size animation is not baked on every frame. */
  const scheduleFields = () => {
    if (!refr) return;
    const rKey = `${w}x${h}`;
    const fKey = refl ? `${rKey}:${refl.pad.join(",")}` : "";
    if (rKey !== refrKey) {
      refrKey = rKey;
      pendRefr = true;
      setPane(`url(#${refractId})${frost}`);
      if (!ringKey.startsWith(`${rKey}@`)) clearRings();
    }
    if (fKey !== reflKey) {
      reflKey = fKey;
      pendRefl = true;
      if (refl) setRefl(`url(#${reflectId})`);
    }
    if (!pendRefr && !pendRefl) return;
    clearTimeout(fieldTimer);
    fieldTimer = window.setTimeout(async () => {
      const doRefr = pendRefr;
      const doRefl = pendRefl && !!refl;
      pendRefr = pendRefl = false;
      const field = refr ;
      const map = refl;
      const res = fieldScales(w, h, Math.min(field.slice.r, w / 2, h / 2));
      try {
        if (doRefr) {
          const region = { x: -REGION, y: -REGION, width: w + 2 * REGION, height: h + 2 * REGION };
          const refrBaked = await bakeFilter(refrFilter, "rxt", "ry", "rmapya", res.y, {
            box: region,
            fields: refractionField(field, w, h, { x: region.x, y: region.y, w: region.width, h: region.height }, res.y, res.x),
          });
          if (rKey === refrKey) {
            // Still the size it was baked for.
            setPane(`url(#${refrBaked})${frost}`);
            bakedOnce = true;
          }
        }
        if (doRefl && map) {
          const box = { x: map.pad[3], y: map.pad[0], width: w, height: h };
          // The field is flat beyond the outline, and the mask discards all
          // of it but the blur's reach into the box.
          const m = Math.ceil(3 * map.blur) + REGION;
          const mask           = { result: "fmask", parts: SLOTS.map((slot) => `fm${slot}`), box, scale: FIELD_SCALE };
          const reflBaked = await bakeFilter(reflFilter, "fx", "fy", "fmapya", res.refl, {
            box: { x: box.x - m, y: box.y - m, width: box.width + 2 * m, height: box.height + 2 * m },
            mask,
          });
          if (fKey === reflKey) setRefl(`url(#${reflBaked})`);
        }
        await applyRings();
      } catch {
        // Canvas or SVG image unavailable: the live graph stays, it only costs more.
      }
    }, bakedOnce ? 300 : 0);
  };

  /** New reflection map: when the bake size or the free space around changes. */
  const rebuildReflection = () => {
    refl = reflect && avail ? buildReflection(reflSize.w, reflSize.h, radius, rim, reflectStrength, avail) : null;
    reflKey = "";
    reflectLayer.hidden = !refl;
    if (!refl) return;

    setFieldImages(reflField, refl);
    setAttr(reflBlur, "stdDeviation", refl.blur);
    const [pt, pr, pb, pl] = refl.pad;
    // Same shape as the mask: keeps the filter work to the outline instead
    // of the whole overhang.
    const clip = `inset(${pt}px ${pr}px ${pb}px ${pl}px round var(--lg-r))`;
    reflectLayer.style.inset = `${-pt}px ${-pr}px ${-pb}px ${-pl}px`;
    setStyle(reflectLayer, "clip-path", clip);
    setStyle(reflectLayer, "-webkit-clip-path", clip);
    for (const slot of SLOTS) setAttr(reflMask[slot] , "href", refl.mask.img[slot] );
    setRefl(`url(#${reflectId})`);
  };

  const bake = (short        ) => {
    baked = short;
    refrKey = reflKey = ""; // new tiles: the precomputed fields are stale
    refr = cachedRefraction(short, radius);
    setFieldImages(refrField, refr);
    for (const slot of SLOTS) setAttr(tiltTiles[slot] , "href", refr.tilt.img[slot] );
    setAttr(tiltRamp, "href", refr.tiltRamp);
    // The reflection depends on the full size, but only follows the bake --
    // otherwise it would rebuild on every frame of a width animation.
    reflSize = { w, h };
    rebuildReflection();
    setPane(`url(#${refractId})${frost}`);
  };

  const onResize = () => {
    const nw = Math.round(host.clientWidth);
    const nh = Math.round(host.clientHeight);
    if (nw < 8 || nh < 8 || (nw === w && nh === h)) return;
    w = nw;
    h = nh;

    const s = Math.min(w, h);
    if (!SVG_BACKDROP) {
      // Frosted fallback: nothing to bake.
    } else if (!refr) {
      avail = measureAvail();
      bake(s);
    } else if (s > baked + BAKE_SLACK_UP) {
      clearTimeout(bakeTimer);
      bake(s);
    } else if (baked - s > BAKE_SLACK_DOWN) {
      clearTimeout(bakeTimer);
      bakeTimer = window.setTimeout(() => {
        const settled = Math.min(Math.round(host.clientWidth), Math.round(host.clientHeight));
        if (Math.abs(settled - s) <= 1 && baked - settled > BAKE_SLACK_DOWN) {
          bake(settled);
          sync();
        }
      }, BAKE_SETTLE_MS);
    } else {
      clearTimeout(bakeTimer);
    }
    sync();
  };

  // Only the reflection depends on where the element sits. Re-measure once
  // the ELEMENT stands still (transitions fire no scroll events), and swap
  // nothing while it moves: a fresh mask is not rasterised for a frame.
  const onView = () => {
    // The fill and the covers go along right away. Waiting for the element
    // to stand still left them behind it for a quarter to half a second
    // whenever it moved: a fixed glass centred in a viewport whose height
    // changes (a mobile address bar) showed its veil and edge light beside it.
    place();
    clearTimeout(viewTimer);
    viewTimer = window.setTimeout(function check() {
      const r = host.getBoundingClientRect();
      const spot = `${Math.round(r.top)}:${Math.round(r.left)}`;
      if (spot !== lastSpot) {
        lastSpot = spot;
        viewTimer = window.setTimeout(check, 120);
        return;
      }
      place();
      const next = measureAvail();
      if (!refr) return;
      // Only rebuild when the overhang actually changes: with room to spare
      // on every side, moving or resizing the element gives the same map.
      const short = Math.min(reflSize.w, reflSize.h);
      const before = avail && reflectionPad(short, avail);
      avail = next;
      if (!before || reflectionPad(short, next).some((v, i) => v !== before[i])) {
        rebuildReflection();
        sync();
      }
    }, 220);
  };

  // Chromium redraws the glass only when something changes under its own
  // outline. The reflection also reads the area around it, so while the page
  // scrolls past with nothing changing right underneath (one flat colour),
  // the reflection holds a stale picture and catches up in a jump: a flicker.
  // The fill changes in a frame callback, once per frame at most: two
  // toggles in one frame would cancel out. A frame that comes too soon after
  // the last redraw passes the toggle on to the next frame, so the last
  // position of a scroll is always drawn.
  let tickAt = -Infinity;
  let tickReq = 0;
  let frameAt = -Infinity;
  // The display's frame time, learnt from the shortest gap seen; it creeps
  // up so a move to a slower display is learnt too.
  let frameMs = 50;
  let gap = TICK_GAP_MS[0] ;
  let gapUntil = -Infinity;
  const applyTick = (now        ) => {
    tickReq = 0;
    const dt = now - frameAt;
    frameAt = now;
    if (dt < TICK_PAUSE_MS) {
      frameMs = Math.min(Math.max(4, dt), frameMs * 1.02);
      const level = dt >= 4 * frameMs + 2 ? 2 : dt >= 2 * frameMs + 2 ? 1 : 0;
      if (level) {
        gap = Math.max(gap, TICK_GAP_MS[level] );
        gapUntil = now + TICK_HOLD_MS;
      }
    }
    if (now > gapUntil) gap = TICK_GAP_MS[0] ;
    if (now - tickAt < gap) {
      tickReq = requestAnimationFrame(applyTick);
      return;
    }
    tickAt = now;
    tick.toggleAttribute("data-tick");
  };
  const refresh = () => {
    if (!tickReq) tickReq = requestAnimationFrame(applyTick);
  };
  const onScroll = () => {
    if (refl) refresh();
    onView();
  };

  // A CSS transition or animation that moves the host or an ancestor (left,
  // top, inset, margin: the recommended way to move the glass) fires no
  // resize and no scroll, so nothing above notices it. Follow it frame by
  // frame until it is over and the host stands still, then re-measure the
  // reflection once. Anchored covers move by themselves; this carries the
  // fill, and covers laid out in px.
  let followReq = 0;
  const moving = () =>
    document.getAnimations().some((a) => {
      // Scroll-driven animations follow the scroll, which onScroll handles.
      if (a.playState !== "running" || a.timeline !== document.timeline) return false;
      const target = (a.effect                         )?.target;
      const end = a.effect?.getComputedTiming().endTime;
      return !!target && target.contains(host) && typeof end === "number" && Number.isFinite(end);
    });
  const follow = () => {
    if (followReq) return;
    let last = "";
    let still = 0;
    const step = () => {
      place();
      const r = host.getBoundingClientRect();
      const spot = `${r.left}:${r.top}:${r.width}:${r.height}`;
      still = spot === last ? still + 1 : 0;
      last = spot;
      if (still < 3 || moving()) {
        followReq = requestAnimationFrame(step);
      } else {
        followReq = 0;
        onView();
      }
    };
    followReq = requestAnimationFrame(step);
  };
  const onMotion = (e       ) => {
    if (e.target instanceof Node && e.target.contains(host)) follow();
  };

  const ro = new ResizeObserver(onResize);
  ro.observe(host);
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onView, { passive: true });
  document.addEventListener("transitionrun", onMotion, { capture: true, passive: true });
  document.addEventListener("animationstart", onMotion, { capture: true, passive: true });
  onResize();
  // The first measurement may run before layout or fonts have settled.
  onView();

  return {
    /**
     * Scrolling is handled already. Content that changes next to the glass on
     * its own (a playing video) still freezes in the reflection; call this
     * for every frame of such content to keep it live.
     */
    refresh,
    /**
     * Re-places the fill under the glass and the covers over it after the
     * host moved without changing size in a way the glass does not see: from
     * a script, say, or from fixed to absolute. Resizes, scrolling and CSS
     * transitions and animations of the host or an ancestor are followed
     * already.
     */
    update() {
      place();
      onView();
    },
    /**
     * True where the browser keeps the covers on the host itself (CSS anchor
     * positioning that follows transforms). They then follow an animated
     * translate of the host too: do not give them the same one. Elsewhere
     * they ignore the host's translate, so give them the same one to follow.
     */
    coversFollowHost: anchors,
    /**
     * A further cover with a fixed tuning, appended to `parent`; hides the
     * built-in one. Make one light and one dark cover and crossfade them with
     * opacity (on a will-change: opacity layer): the compositor blends them
     * without repainting anything. Positioned like the host, so with a host
     * that is not fixed, `parent` must be its parent.
     */
    addCover(parent             , dark        ) {
      const c = makeCover();
      c.style.setProperty("--lg-dark", String(dark));
      parent.append(c);
      covers.push(c);
      cover.hidden = true;
      place();
      sync();
      return c;
    },
    destroy() {
      ro.disconnect();
      clearTimeout(bakeTimer);
      clearTimeout(viewTimer);
      clearTimeout(fieldTimer);
      cancelAnimationFrame(tickReq);
      cancelAnimationFrame(followReq);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onView);
      document.removeEventListener("transitionrun", onMotion, { capture: true });
      document.removeEventListener("animationstart", onMotion, { capture: true });
      host.querySelectorAll(":scope > .lg-layer, :scope > .lg-defs").forEach((n) => n.remove());
      tick.remove();
      for (const c of covers) c.remove();
      if (anchors) {
        if (ownAnchor) host.style.setProperty("anchor-name", ownAnchor);
        else host.style.removeProperty("anchor-name");
      }
      host.classList.remove("lg-host");
    },
  };
}

window.nordifyGlass = {createLiquidGlass, supportsRefraction};
})();
