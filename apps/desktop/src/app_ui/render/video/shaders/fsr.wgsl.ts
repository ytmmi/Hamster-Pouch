/**
 * AMD FidelityFX Super Resolution 1.0 (FSR 1.0) WGSL 片元着色器：
 * - `FSR_EASU_WGSL`：12-tap 边沿自适应空间上采样（局部梯度主方向 + 各向异性近似 Lanczos2 + min/max 防振铃钳位）；
 * - `FSR_RCAS_WGSL`：5-tap 十字邻域鲁棒对比度自适应锐化（含高/暗部极限保护，避免过冲与放噪）。
 */

export const FSR_EASU_WGSL = /* wgsl */ `
struct EasuUniform {
  srcSize: vec2<f32>,
  dstSize: vec2<f32>,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
@group(0) @binding(2) var<uniform> u: EasuUniform;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  let pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pts[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn luma(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn sampleSrc(px: vec2<f32>) -> vec3<f32> {
  let uv = (px + vec2<f32>(0.5)) / u.srcSize;
  return textureSampleLevel(srcTex, srcSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
}

fn easuTap(
  off: vec2<f32>,
  dir: vec2<f32>,
  len2: vec2<f32>,
  lob: f32,
  clp: f32,
  c: vec3<f32>,
  aC: ptr<function, vec3<f32>>,
  aW: ptr<function, f32>,
) {
  let v = vec2<f32>(
    off.x * dir.x + off.y * dir.y,
    off.x * (-dir.y) + off.y * dir.x,
  );
  let p = v * len2;
  let d2 = min(dot(p, p), clp);
  var wB = 0.4 * d2 - 1.0;
  var wA = lob * d2 - 1.0;
  wB = wB * wB;
  wA = wA * wA;
  wB = 1.5625 * wB - 0.5625;
  let w = wB * wA;
  *aC += c * w;
  *aW += w;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let pp = in.uv * u.srcSize - vec2<f32>(0.5);
  let fp = floor(pp);
  let f = pp - fp;

  // 12-tap 十字包围采样（4x4 减去四角）
  let b = sampleSrc(fp + vec2<f32>(0.0, -1.0));
  let c = sampleSrc(fp + vec2<f32>(1.0, -1.0));
  let e = sampleSrc(fp + vec2<f32>(-1.0, 0.0));
  let ff = sampleSrc(fp + vec2<f32>(0.0, 0.0));
  let g = sampleSrc(fp + vec2<f32>(1.0, 0.0));
  let h = sampleSrc(fp + vec2<f32>(2.0, 0.0));
  let i = sampleSrc(fp + vec2<f32>(-1.0, 1.0));
  let j = sampleSrc(fp + vec2<f32>(0.0, 1.0));
  let k = sampleSrc(fp + vec2<f32>(1.0, 1.0));
  let l = sampleSrc(fp + vec2<f32>(2.0, 1.0));
  let n = sampleSrc(fp + vec2<f32>(0.0, 2.0));
  let o = sampleSrc(fp + vec2<f32>(1.0, 2.0));

  let lb = luma(b); let lc = luma(c);
  let le = luma(e); let lf = luma(ff); let lg = luma(g); let lh = luma(h);
  let li = luma(i); let lj = luma(j); let lk = luma(k); let ll = luma(l);
  let ln = luma(n); let lo = luma(o);

  // 4 组 2x2 子块双线性融合估计边沿方向与各向异性长度
  let w0 = (1.0 - f.x) * (1.0 - f.y);
  let w1 = f.x * (1.0 - f.y);
  let w2 = (1.0 - f.x) * f.y;
  let w3 = f.x * f.y;

  let dc0 = lg - le;
  let dn0 = lj - lb;
  let dc1 = lh - lf;
  let dn1 = lk - lc;
  let dc2 = lk - li;
  let dn2 = ln - lf;
  let dc3 = ll - lj;
  let dn3 = lo - lg;

  var dir = vec2<f32>(
    dc0 * w0 + dc1 * w1 + dc2 * w2 + dc3 * w3,
    dn0 * w0 + dn1 * w1 + dn2 * w2 + dn3 * w3,
  );
  let lenF =
    (abs(dc0) / max(abs(lg - lf) + abs(lf - le), 1e-5)) * w0 +
    (abs(dc1) / max(abs(lh - lg) + abs(lg - lf), 1e-5)) * w1 +
    (abs(dc2) / max(abs(lk - lj) + abs(lj - li), 1e-5)) * w2 +
    (abs(dc3) / max(abs(ll - lk) + abs(lk - lj), 1e-5)) * w3;

  let dirSq = dot(dir, dir);
  if (dirSq > 1e-6) {
    dir = dir * inverseSqrt(dirSq);
  } else {
    dir = vec2<f32>(1.0, 0.0);
  }

  let stretch = clamp((abs(dir.x) + abs(dir.y)) / max(abs(dir.x), max(abs(dir.y), 1e-4)), 1.0, 2.0);
  let str = clamp(lenF, 0.0, 1.0);
  let len2 = vec2<f32>(
    1.0 + (stretch - 1.0) * str,
    1.0 - 0.5 * str,
  );
  let lob = 0.5 + (0.21 - 0.5) * str;
  let clp = 1.0 / max(lob, 0.1);

  var aC = vec3<f32>(0.0);
  var aW = 0.0;
  easuTap(vec2<f32>(0.0, -1.0) - f, dir, len2, lob, clp, b, &aC, &aW);
  easuTap(vec2<f32>(1.0, -1.0) - f, dir, len2, lob, clp, c, &aC, &aW);
  easuTap(vec2<f32>(-1.0, 0.0) - f, dir, len2, lob, clp, e, &aC, &aW);
  easuTap(vec2<f32>(0.0, 0.0) - f, dir, len2, lob, clp, ff, &aC, &aW);
  easuTap(vec2<f32>(1.0, 0.0) - f, dir, len2, lob, clp, g, &aC, &aW);
  easuTap(vec2<f32>(2.0, 0.0) - f, dir, len2, lob, clp, h, &aC, &aW);
  easuTap(vec2<f32>(-1.0, 1.0) - f, dir, len2, lob, clp, i, &aC, &aW);
  easuTap(vec2<f32>(0.0, 1.0) - f, dir, len2, lob, clp, j, &aC, &aW);
  easuTap(vec2<f32>(1.0, 1.0) - f, dir, len2, lob, clp, k, &aC, &aW);
  easuTap(vec2<f32>(2.0, 1.0) - f, dir, len2, lob, clp, l, &aC, &aW);
  easuTap(vec2<f32>(0.0, 2.0) - f, dir, len2, lob, clp, n, &aC, &aW);
  easuTap(vec2<f32>(1.0, 2.0) - f, dir, len2, lob, clp, o, &aC, &aW);

  let min4 = min(min(ff, g), min(j, k));
  let max4 = max(max(ff, g), max(j, k));
  let res = aC / max(aW, 1e-5);
  return vec4<f32>(clamp(res, min4, max4), 1.0);
}
`;

export const FSR_RCAS_WGSL = /* wgsl */ `
struct RcasUniform {
  texSize: vec2<f32>,
  sharpness: f32,
  _pad: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
@group(0) @binding(2) var<uniform> u: RcasUniform;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  let pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pts[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn luma(c: vec3<f32>) -> f32 {
  return c.r * 0.5 + c.g + c.b * 0.5;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let texel = vec2<f32>(1.0) / max(u.texSize, vec2<f32>(1.0));
  let e = textureSampleLevel(srcTex, srcSamp, in.uv, 0.0).rgb;
  let b = textureSampleLevel(srcTex, srcSamp, clamp(in.uv + vec2<f32>(0.0, -texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let d = textureSampleLevel(srcTex, srcSamp, clamp(in.uv + vec2<f32>(-texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let f = textureSampleLevel(srcTex, srcSamp, clamp(in.uv + vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let h = textureSampleLevel(srcTex, srcSamp, clamp(in.uv + vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;

  let bL = luma(b);
  let dL = luma(d);
  let eL = luma(e);
  let fL = luma(f);
  let hL = luma(h);

  let nz = clamp(abs(0.25 * (bL + dL + fL + hL) - eL) / max(max(max(bL, dL), max(fL, hL)) - min(min(bL, dL), min(fL, hL)), 1e-4), 0.0, 1.0);
  let noiseLimit = 1.0 - 0.5 * nz;

  let mn4 = min(min(b, d), min(f, h));
  let mx4 = max(max(b, d), max(f, h));
  let hitMin = mn4 / max(4.0 * mx4, vec3<f32>(1e-4));
  let hitMax = (vec3<f32>(1.0) - mx4) / max(4.0 * mn4 - vec3<f32>(4.0), vec3<f32>(-1e-4));
  let lobeRGB = max(-hitMin, hitMax);
  let lobe = max(-0.22, min(0.0, max(lobeRGB.r, max(lobeRGB.g, lobeRGB.b)))) * u.sharpness * noiseLimit;

  let rcpW = 1.0 / (4.0 * lobe + 1.0);
  let outRgb = clamp((lobe * (b + d + f + h) + e) * rcpW, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(outRgb, 1.0);
}
`;
