/**
 * Temporal Oversample 帧节拍混合着色器（WGSL）。
 *
 * 在源分辨率 `rgba16float` 空间对 `frameRing[prev]` 与 `frameRing[curr]` 执行混合，
 * 避免在每次 60/120Hz rAF 刷新时重复运行昂贵的多轮去色带与调色 Pass。
 * 内置零回读 GPU 3×3 九点全局亮度 SAD 切镜防鬼影保护：
 * 当检测到硬切镜头（`sceneSad > sceneCutThreshold`）时直接输出当前帧。
 */

export const TEMPORAL_WGSL = /* wgsl */ `
struct TemporalUniforms {
  // x: mixAlpha (0=prev, 1=curr), y: sceneCutThreshold (0.10..0.60), z/w: reserved
  params: vec4f,
};

@group(0) @binding(0) var prevTex: texture_2d<f32>;
@group(0) @binding(1) var currTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> u: TemporalUniforms;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  var out: VsOut;
  let x = f32((idx << 1u) & 2u);
  let y = f32(idx & 2u);
  out.pos = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2f(x, y);
  return out;
}

fn luma709(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn sceneLumaSad() -> f32 {
  var sad = 0.0;
  for (var iy: i32 = 0; iy < 3; iy = iy + 1) {
    let v = 0.2 + f32(iy) * 0.3;
    for (var ix: i32 = 0; ix < 3; ix = ix + 1) {
      let hu = 0.2 + f32(ix) * 0.3;
      let p = textureSampleLevel(prevTex, samp, vec2f(hu, v), 0.0).rgb;
      let c = textureSampleLevel(currTex, samp, vec2f(hu, v), 0.0).rgb;
      sad = sad + abs(luma709(c) - luma709(p));
    }
  }
  return sad / 9.0;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let curr = textureSampleLevel(currTex, samp, in.uv, 0.0).rgb;
  let alpha = clamp(u.params.x, 0.0, 1.0);
  if (alpha >= 0.99) {
    return vec4f(curr, 1.0);
  }
  let sad = sceneLumaSad();
  if (sad > u.params.y) {
    return vec4f(curr, 1.0);
  }
  let prev = textureSampleLevel(prevTex, samp, in.uv, 0.0).rgb;
  return vec4f(mix(prev, curr, alpha), 1.0);
}
`;