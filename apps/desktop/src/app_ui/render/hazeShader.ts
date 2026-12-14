/**
 * 色晕的 **WGSL 着色器**（2026-12-04 / D255，2026-12-14 性能优化）。
 *
 * 单独成文件而不是内联在渲染器里：着色器是**可以独立审阅与替换**的一段程序（改噪声、
 * 改合成方式都不该动 JS 的管线代码），而内联成转义字符串后既读不了也 diff 不了。
 *
 * ## 性能优化要点
 *
 * D255 首版每像素每帧算 6 次 4 层 `fbm`（24 次 `valueNoise` + 12 次三角函数），在集显上
 * 仍占 ~45–58% GPU。现在改为：
 * 1. 初始化时用 `HAZE_BAKE_SHADER_WGSL` 一次性烘焙一张 256×256 无缝周期 4 层 fbm 纹理（R/G 双种子），
 *    运行时 `shapeAt` 只需一次硬件双线性 `textureSampleLevel`；
 * 2. 旋转的 `cos/sin` 由 CPU 算好写进 uniform `rots`，片元零三角函数调用；
 * 3. `r0 > 1.62`（`smoothstep` 严格为 0 的包络外）与 `fade <= 0.002` 直接跳过采样。
 */

/** 烘焙纹理尺寸（2 的幂，无缝平铺）。 */
export const HAZE_NOISE_TEX_SIZE = 256;

export const HAZE_SHADER_WGSL = /* wgsl */ `
struct Uniforms {
  colors: array<vec4<f32>, 3>,
  xforms: array<vec4<f32>, 3>,
  rots: array<vec4<f32>, 3>,
  fades: array<vec4<f32>, 3>,
  base: vec4<f32>,
  meta: vec4<f32>,
  viewport: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var noiseTex: texture_2d<f32>;
@group(0) @binding(2) var noiseSamp: sampler;

@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, 3.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, -1.0),
  );
  return vec4<f32>(corners[index], 0.0, 1.0);
}

// 一团一层的形状贡献。uv 是舞台归一化坐标，aspect 只用来把圆矫正成圆。
fn shapeAt(uv: vec2<f32>, aspect: f32, idx: i32, layer: i32) -> f32 {
  let xf = u.xforms[idx];
  let rt = u.rots[idx];
  let center = vec2<f32>(0.5 + xf.x, 0.5 + xf.y);
  var d = uv - center;
  d.x = d.x * aspect;
  d = vec2<f32>(d.x * rt.x - d.y * rt.y, d.x * rt.y + d.y * rt.x);
  let radius = max(0.40 * xf.z, 0.0001);
  let r0 = length(d) / radius;
  // (n - 0.5) * 0.80 最大偏移 ±0.40；r >= 1.22 时 smoothstep 恒为 0，故 r0 > 1.62 必贡献 0。
  if (r0 > 1.62) {
    return 0.0;
  }
  let seedOff = select(0.0, 0.37, layer == 1);
  let drift = vec2<f32>(u.meta.x * 0.0075 + seedOff, u.meta.x * 0.0052 + seedOff * 1.7);
  let samp = textureSampleLevel(noiseTex, noiseSamp, d * 0.52 + drift, 0.0);
  let n = select(samp.r, samp.g, layer == 1);
  let r = r0 + (n - 0.5) * 0.80;
  return 1.0 - smoothstep(0.58, 1.22, r);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = pos.xy / u.viewport.xy;
  let aspect = u.viewport.x / max(u.viewport.y, 1.0);

  var glow = vec3<f32>(0.0);
  for (var i = 0; i < 3; i = i + 1) {
    let fade = u.fades[i];
    var a = 0.0;
    if (fade.x > 0.002) {
      a = a + shapeAt(uv, aspect, i, 0) * fade.x;
    }
    if (fade.y > 0.002) {
      a = a + shapeAt(uv, aspect, i, 1) * fade.y;
    }
    glow = glow + u.colors[i].rgb * (a * u.colors[i].a);
  }

  let base = u.base.rgb;
  var rgb = base + glow;

  // 暗角：四角压到基色，与 CSS 的 .player-haze::after 同向（中间留给文字）。
  let centered = (uv - vec2<f32>(0.5, 0.46)) * vec2<f32>(aspect, 1.0);
  let vig = smoothstep(0.35, 1.05, length(centered));
  rgb = rgb * mix(vec3<f32>(1.0), base * u.base.a, vig * u.meta.z);

  return vec4<f32>(rgb, 1.0);
}
`;

/** 启动时执行一次：生成 256×256 无缝周期 4 层 fbm 纹理（R/G 双独立种子）。 */
export const HAZE_BAKE_SHADER_WGSL = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, 3.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, -1.0),
  );
  return vec4<f32>(corners[index], 0.0, 1.0);
}

fn hash21p(p: vec2<f32>, period: f32, seed: f32) -> f32 {
  let w = p - floor(p / period) * period;
  var q = fract((w + seed) * vec2<f32>(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn periodicNoise(uv: vec2<f32>, period: f32, seed: f32) -> f32 {
  let p = uv * period;
  let i = floor(p);
  let f = fract(p);
  let a = hash21p(i, period, seed);
  let b = hash21p(i + vec2<f32>(1.0, 0.0), period, seed);
  let c = hash21p(i + vec2<f32>(0.0, 1.0), period, seed);
  let d = hash21p(i + vec2<f32>(1.0, 1.0), period, seed);
  let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

fn periodicFbm(uv: vec2<f32>, seed: f32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var period = 6.0;
  for (var i = 0; i < 4; i = i + 1) {
    sum = sum + periodicNoise(uv, period, seed + f32(i) * 19.3) * amp;
    period = period * 2.0;
    amp = amp * 0.5;
  }
  return sum;
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = pos.xy / ${HAZE_NOISE_TEX_SIZE}.0;
  return vec4<f32>(periodicFbm(uv, 0.0), periodicFbm(uv, 37.0), 0.0, 1.0);
}
`;
