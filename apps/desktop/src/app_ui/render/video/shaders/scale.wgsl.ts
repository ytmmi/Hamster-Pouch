/**
 * Pass 2 & Pass 3 着色器：2-Pass 可分离高阶缩放（运行在 `rgba16float` 中间纹理上）。
 * - 上采样支持：`bilinear` / `bicubic(Catmull-Rom)` / `lanczos2` / `lanczos3` / `ewa_lanczos(Jinc 近似)`
 *   + 可选 Sigmoid 光空间上采样 + 局部极值 Anti-Ringing 抑振铃；
 * - 下采样支持：Linear-Light 线性光空间 `hermite` / `mitchell` / `lanczos2`。
 */

export const SCALE_WGSL = /* wgsl */ `
struct ScaleParams {
  // x: srcW, y: srcH, z: dstW, w: dstH
  dims: vec4<f32>,
  // x: dirX (1=H, 0=V), y: dirY (0=H, 1=V), z: kernelId, w: flags (bit0=antiRing, bit1=sigmoid, bit2=linearDown)
  mode: vec4<f32>,
};

// kernelId 编码:
// 0 = bilinear
// 1 = bicubic (Catmull-Rom)
// 2 = lanczos2
// 3 = lanczos3
// 4 = ewa_lanczos (单 Pass 2D Jinc 近似，仅在 H Pass 执行时直接输出，V Pass 走直采)
// 5 = hermite (downscale)
// 6 = mitchell (downscale)

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var linearSamp: sampler;
@group(0) @binding(2) var<uniform> params: ScaleParams;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  var t = array<vec2<f32>, 3>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(2.0, 1.0),
    vec2<f32>(0.0, -1.0),
  );
  var out: VsOut;
  out.pos = vec4<f32>(p[idx], 0.0, 1.0);
  out.uv = t[idx];
  return out;
}

const PI: f32 = 3.14159265359;
const SIG_K: f32 = 6.5;
const SIG_C: f32 = 0.75;

fn toLinear(c: vec3<f32>) -> vec3<f32> {
  return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn toSrgb(c: vec3<f32>) -> vec3<f32> {
  return pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

fn sigForward(c: vec3<f32>) -> vec3<f32> {
  let lo = 1.0 / (1.0 + exp(SIG_K * SIG_C));
  let hi = 1.0 / (1.0 + exp(SIG_K * (SIG_C - 1.0)));
  let v = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  return SIG_C - log(max(vec3<f32>(1e-5), 1.0 / mix(vec3<f32>(lo), vec3<f32>(hi), v) - 1.0)) / SIG_K;
}

fn sigInverse(c: vec3<f32>) -> vec3<f32> {
  let lo = 1.0 / (1.0 + exp(SIG_K * SIG_C));
  let hi = 1.0 / (1.0 + exp(SIG_K * (SIG_C - 1.0)));
  let s = 1.0 / (1.0 + exp(SIG_K * (SIG_C - c)));
  return clamp((s - vec3<f32>(lo)) / max(1e-5, hi - lo), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn sinc(x: f32) -> f32 {
  if (abs(x) < 1e-5) {
    return 1.0;
  }
  let px = PI * x;
  return sin(px) / px;
}

fn lanczosWeight(x: f32, lobes: f32) -> f32 {
  let ax = abs(x);
  if (ax >= lobes) {
    return 0.0;
  }
  return sinc(x) * sinc(x / lobes);
}

fn mitchellWeight(x: f32, b: f32, c: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1.0) {
    return ((12.0 - 9.0 * b - 6.0 * c) * ax * ax * ax
      + (-18.0 + 12.0 * b + 6.0 * c) * ax * ax
      + (6.0 - 2.0 * b)) / 6.0;
  }
  if (ax < 2.0) {
    return ((-b - 6.0 * c) * ax * ax * ax
      + (6.0 * b + 30.0 * c) * ax * ax
      + (-12.0 * b - 48.0 * c) * ax
      + (8.0 * b + 24.0 * c)) / 6.0;
  }
  return 0.0;
}

fn hermiteWeight(x: f32) -> f32 {
  let ax = abs(x);
  if (ax >= 1.0) {
    return 0.0;
  }
  return (2.0 * ax - 3.0) * ax * ax + 1.0;
}

fn jincApproxWeight(r: f32, radius: f32) -> f32 {
  let ar = abs(r);
  if (ar >= radius) {
    return 0.0;
  }
  if (ar < 1e-4) {
    return 1.0;
  }
  // 以 Hann-windowed sinc 径向化近似 Jinc，零外部 Bessel 查表且斜线抗锯齿优异
  let w = 0.5 + 0.5 * cos(PI * ar / radius);
  return sinc(ar * 0.92) * w;
}

fn evalKernel(x: f32, kernelId: i32) -> f32 {
  switch kernelId {
    case 1: { return mitchellWeight(x, 0.0, 0.5); }
    case 2: { return lanczosWeight(x, 2.0); }
    case 3: { return lanczosWeight(x, 3.0); }
    case 5: { return hermiteWeight(x); }
    case 6: { return mitchellWeight(x, 1.0 / 3.0, 1.0 / 3.0); }
    default: { return max(0.0, 1.0 - abs(x)); }
  }
}

fn kernelRadius(kernelId: i32) -> f32 {
  switch kernelId {
    case 3: { return 3.0; }
    case 5: { return 1.0; }
    case 0: { return 1.0; }
    default: { return 2.0; }
  }
}

fn fetchTransformed(uv: vec2<f32>, useSigmoid: bool, useLinear: bool) -> vec3<f32> {
  var c = textureSampleLevel(srcTex, linearSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  if (useLinear) {
    c = toLinear(c);
  }
  if (useSigmoid) {
    c = sigForward(c);
  }
  return c;
}

fn finishTransformed(cIn: vec3<f32>, useSigmoid: bool, useLinear: bool) -> vec3<f32> {
  var c = cIn;
  if (useSigmoid) {
    c = sigInverse(c);
  }
  if (useLinear) {
    c = toSrgb(c);
  }
  return clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let kernelId = i32(params.mode.z + 0.5);
  let flags = i32(params.mode.w + 0.5);
  let antiRing = (flags & 1) != 0;
  let useSigmoid = (flags & 2) != 0;
  let useLinear = (flags & 4) != 0;

  let srcSize = max(params.dims.xy, vec2<f32>(1.0));
  let dstSize = max(params.dims.zw, vec2<f32>(1.0));
  let invSrc = 1.0 / srcSize;

  if (kernelId == 0) {
    let direct = textureSampleLevel(srcTex, linearSamp, in.uv, 0.0).rgb;
    return vec4<f32>(direct, 1.0);
  }

  // EWA-Lanczos 近似：在 2D 径向窗口内完成 4×4 采样（H pass 直接写，V pass 直通）
  if (kernelId == 4) {
    if (params.mode.x < 0.5) {
      let direct = textureSampleLevel(srcTex, linearSamp, in.uv, 0.0).rgb;
      return vec4<f32>(direct, 1.0);
    }
    let pos = in.uv * srcSize - vec2<f32>(0.5);
    let base = floor(pos);
    let frac = pos - base;
    var acc = vec3<f32>(0.0);
    var wSum = 0.0;
    var lo = vec3<f32>(1e9);
    var hi = vec3<f32>(-1e9);
    for (var j = -1; j <= 2; j = j + 1) {
      for (var i = -1; i <= 2; i = i + 1) {
        let off = vec2<f32>(f32(i) - frac.x, f32(j) - frac.y);
        let r = length(off);
        let w = jincApproxWeight(r, 2.25);
        let suv = (base + vec2<f32>(f32(i) + 0.5, f32(j) + 0.5)) * invSrc;
        let sampleC = fetchTransformed(suv, useSigmoid, false);
        acc = acc + sampleC * w;
        wSum = wSum + w;
        if (i >= 0 && i <= 1 && j >= 0 && j <= 1) {
          lo = min(lo, sampleC);
          hi = max(hi, sampleC);
        }
      }
    }
    var outC = acc / max(1e-5, wSum);
    if (antiRing) {
      outC = mix(outC, clamp(outC, lo, hi), 0.75);
    }
    return vec4<f32>(finishTransformed(outC, useSigmoid, false), 1.0);
  }

  let dir = params.mode.xy;
  let axisSrc = dot(srcSize, dir);
  let axisDst = dot(dstSize, dir);
  let ratio = max(1.0, axisSrc / max(1.0, axisDst));
  let isDown = axisDst < axisSrc * 0.99;

  let baseR = kernelRadius(kernelId);
  let effR = min(4.0, baseR * ratio);
  let tapsHalf = i32(ceil(effR));

  let coord = dot(in.uv * srcSize, dir) - 0.5;
  let baseIdx = floor(coord);
  let frac = coord - baseIdx;

  var acc = vec3<f32>(0.0);
  var wSum = 0.0;
  var lo = vec3<f32>(1e9);
  var hi = vec3<f32>(-1e9);

  for (var i = -4; i <= 4; i = i + 1) {
    if (abs(i) > tapsHalf) {
      continue;
    }
    let dx = (f32(i) - frac) / ratio;
    let w = evalKernel(dx, kernelId);
    if (abs(w) < 1e-6) {
      continue;
    }
    var suv = in.uv;
    if (dir.x > 0.5) {
      suv.x = (baseIdx + f32(i) + 0.5) * invSrc.x;
    } else {
      suv.y = (baseIdx + f32(i) + 0.5) * invSrc.y;
    }
    let c = fetchTransformed(suv, useSigmoid && !isDown, useLinear && isDown);
    acc = acc + c * w;
    wSum = wSum + w;
    if (i == 0 || i == 1) {
      lo = min(lo, c);
      hi = max(hi, c);
    }
  }

  var outC = acc / max(1e-5, wSum);
  if (antiRing && !isDown) {
    outC = mix(outC, clamp(outC, lo, hi), 0.72);
  }
  return vec4<f32>(finishTransformed(outC, useSigmoid && !isDown, useLinear && isDown), 1.0);
}
`;
