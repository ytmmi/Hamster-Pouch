/**
 * 色晕的 **WGSL 着色器**（2026-12-04 / D255）。
 *
 * 单独成文件而不是内联在渲染器里：着色器是**可以独立审阅与替换**的一段程序（改噪声、
 * 改合成方式都不该动 JS 的管线代码），而内联成转义字符串后既读不了也 diff 不了。
 *
 * ## 一个片元做完全部
 *
 * CSS 版是六层 `mask-image` + 六个 transform/opacity 动画，合成器每帧要为每层做一次
 * 遮罩重采样。这里把三团光斑的漂移、两层交叉淡入、噪波轮廓全部折算进片元着色器，
 * **每像素只算一遍**，全屏一次 draw call。
 *
 * ## 三团怎么叠
 *
 * 三团按"加色"叠（`glow + rgb * a`），与 CSS 版里多层光斑越叠越亮的观感同向。每团
 * **两层**（D177 的口径：单张纹理怎么转轮廓都是那张图，两层交叉淡入时轮廓才是两张图
 * 的和），两层用**不同种子**的噪声，所以叠加后轮廓一直在变，而不是把一张图淡进淡出。
 */

export const HAZE_SHADER_WGSL = /* wgsl */ `
struct Uniforms {
  colors: array<vec4<f32>, 3>,
  xforms: array<vec4<f32>, 3>,
  fades: array<vec4<f32>, 3>,
  base: vec4<f32>,
  meta: vec4<f32>,
  viewport: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, 3.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, -1.0),
  );
  return vec4<f32>(corners[index], 0.0, 1.0);
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q = q + dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn valueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// 分形噪声：四层不同频率叠起来，得到 D168 要求的"放大的、随时间变换的噪波"。
fn fbm(p: vec2<f32>) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var q = p;
  for (var i = 0; i < 4; i = i + 1) {
    sum = sum + valueNoise(q) * amp;
    q = q * 2.03;
    amp = amp * 0.5;
  }
  return sum;
}

// 一团一层的形状贡献。uv 是舞台归一化坐标，aspect 只用来把圆矫正成圆。
fn shapeAt(uv: vec2<f32>, aspect: f32, idx: i32, seed: f32) -> f32 {
  let xf = u.xforms[idx];
  let center = vec2<f32>(0.5 + xf.x, 0.5 + xf.y);
  var d = uv - center;
  d.x = d.x * aspect;
  let c = cos(-xf.w);
  let s = sin(-xf.w);
  d = vec2<f32>(d.x * c - d.y * s, d.x * s + d.y * c);
  let radius = max(0.40 * xf.z, 0.0001);
  let r0 = length(d) / radius;
  let drift = vec2<f32>(u.meta.x * 0.045 + seed, u.meta.x * 0.031 + seed * 1.7);
  let n = fbm(d * 3.1 + drift);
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
    let a0 = shapeAt(uv, aspect, i, 0.0) * fade.x;
    let a1 = shapeAt(uv, aspect, i, 37.0) * fade.y;
    let a = (a0 + a1) * u.colors[i].a;
    glow = glow + u.colors[i].rgb * a;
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
