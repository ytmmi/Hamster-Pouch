/**
 * bacondither 风格自适应锐化 + 局部微对比度（Clarity）WGSL 片元着色器：
 * 面向电影/实拍/纪录片等通用内容：
 * - 基于局部梯度与软阈值限幅，保护肤色/天空等低对比平坦区域，避免放大底噪与产生白边振铃；
 * - 叠加温和的局部微对比度（`clarity` 0–1），防止色偏与高光裁切。
 */

export const ADAPTIVE_SHARPEN_WGSL = /* wgsl */ `
struct AdaptiveUniform {
  texSize: vec2<f32>,
  strength: f32,
  clarity: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
@group(0) @binding(2) var<uniform> u: AdaptiveUniform;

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

fn softLim(v: f32, lim: f32) -> f32 {
  let s = clamp(v / max(lim, 1e-4), -1.0, 1.0);
  return lim * (s - 0.15 * s * s * s);
}

fn sampleClamped(uv: vec2<f32>) -> vec3<f32> {
  return textureSampleLevel(srcTex, srcSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let texel = vec2<f32>(1.0) / max(u.texSize, vec2<f32>(1.0));
  let c0 = sampleClamped(in.uv);
  let cN = sampleClamped(in.uv + vec2<f32>(0.0, -texel.y));
  let cS = sampleClamped(in.uv + vec2<f32>(0.0, texel.y));
  let cW = sampleClamped(in.uv + vec2<f32>(-texel.x, 0.0));
  let cE = sampleClamped(in.uv + vec2<f32>(texel.x, 0.0));
  let cNW = sampleClamped(in.uv + vec2<f32>(-texel.x, -texel.y));
  let cNE = sampleClamped(in.uv + vec2<f32>(texel.x, -texel.y));
  let cSW = sampleClamped(in.uv + vec2<f32>(-texel.x, texel.y));
  let cSE = sampleClamped(in.uv + vec2<f32>(texel.x, texel.y));

  let l0 = luma(c0);
  let blur = (cN + cS + cW + cE) * 0.15 + (cNW + cNE + cSW + cSE) * 0.10;
  let lBlur = luma(blur);

  let minL = min(min(min(luma(cN), luma(cS)), min(luma(cW), luma(cE))), l0);
  let maxL = max(max(max(luma(cN), luma(cS)), max(luma(cW), luma(cE))), l0);
  let localContrast = max(maxL - minL, 0.0);

  // 低对比度平坦区（肤色/天空）抑制锐化，避免放噪；强对比硬边略微收敛防白边
  let flatMask = smoothstep(0.015, 0.08, localContrast);
  let haloGuard = 1.0 - smoothstep(0.35, 0.75, localContrast) * 0.45;
  let weight = flatMask * haloGuard;

  let detail = l0 - lBlur;
  let sharpDelta = softLim(detail * (0.45 + 1.35 * u.strength), 0.12) * u.strength * weight;

  // 局部微对比度（Clarity）：大半径采样（2.5 texel）轻柔提升质感
  var clarityDelta = 0.0;
  if (u.clarity > 0.001) {
    let r = texel * 2.5;
    let wide = (
      sampleClamped(in.uv + vec2<f32>(r.x, 0.0)) +
      sampleClamped(in.uv - vec2<f32>(r.x, 0.0)) +
      sampleClamped(in.uv + vec2<f32>(0.0, r.y)) +
      sampleClamped(in.uv - vec2<f32>(0.0, r.y))
    ) * 0.25;
    let lWide = luma(wide);
    let midWeight = 4.0 * l0 * (1.0 - l0); // 中间调权重最高，保护高光/暗部
    clarityDelta = softLim((l0 - lWide) * 0.85, 0.10) * u.clarity * (0.35 + 0.65 * midWeight);
  }

  let outRgb = clamp(c0 + vec3<f32>(sharpDelta + clarityDelta), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(outRgb, 1.0);
}
`;
