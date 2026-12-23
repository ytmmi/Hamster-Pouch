/**
 * Pass 4 着色器：几何呈现（精确 drawRect + 旋转/翻转）+ AMD FidelityFX CAS 对比度自适应锐化 + 末端抖动量化。
 */

export const POST_WGSL = /* wgsl */ `
struct PostParams {
  // x: drawX/cw, y: drawY/ch, z: drawW/cw, w: drawH/ch
  drawRect: vec4<f32>,
  // x: canvasW, y: canvasH, z: frameIndex, w: rotSteps (0/1/2/3)
  canvasMeta: vec4<f32>,
  // x: flipH (0/1), y: flipV (0/1), z: sharpen (0..1), w: ditherMode (0=off, 1=blue_noise, 2=ign_tpdf, 3=ordered)
  fx: vec4<f32>,
  // x: quantLevels (255 or 1023), y: texW, z: texH, w: unused
  quant: vec4<f32>,
};

@group(0) @binding(0) var imgTex: texture_2d<f32>;
@group(0) @binding(1) var linearSamp: sampler;
@group(0) @binding(2) var blueNoiseTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> params: PostParams;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screenUv: vec2<f32>,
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
  out.screenUv = t[idx];
  return out;
}

fn rotateUv(uv: vec2<f32>, steps: i32) -> vec2<f32> {
  let c = uv - vec2<f32>(0.5);
  var r = c;
  switch steps {
    case 1: { r = vec2<f32>(c.y, -c.x); }
    case 2: { r = vec2<f32>(-c.x, -c.y); }
    case 3: { r = vec2<f32>(-c.y, c.x); }
    default: { r = c; }
  }
  return r + vec2<f32>(0.5);
}

fn bayer8(coord: vec2<i32>) -> f32 {
  var x = coord.x & 7;
  var y = coord.y & 7;
  var v = 0;
  var mask = 4;
  for (var i = 0; i < 3; i = i + 1) {
    let bx = select(0, 1, (x & mask) != 0);
    let by = select(0, 1, (y & mask) != 0);
    v = (v << 2) | ((bx ^ by) * 2 + by);
    mask = mask >> 1;
  }
  return (f32(v) + 0.5) / 64.0 - 0.5;
}

fn ign(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

/** AMD FidelityFX CAS 5-tap 对比度自适应锐化。 */
fn applyCas(uv: vec2<f32>, sharpness: f32, texSize: vec2<f32>) -> vec3<f32> {
  let e = textureSampleLevel(imgTex, linearSamp, uv, 0.0).rgb;
  if (sharpness <= 0.001) {
    return e;
  }
  let dx = vec2<f32>(1.0 / texSize.x, 0.0);
  let dy = vec2<f32>(0.0, 1.0 / texSize.y);
  let b = textureSampleLevel(imgTex, linearSamp, clamp(uv - dy, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let d = textureSampleLevel(imgTex, linearSamp, clamp(uv - dx, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let f = textureSampleLevel(imgTex, linearSamp, clamp(uv + dx, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
  let h = textureSampleLevel(imgTex, linearSamp, clamp(uv + dy, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;

  let mn = min(min(min(d, e), min(f, b)), h);
  let mx = max(max(max(d, e), max(f, b)), h);
  let amp = clamp(min(mn, vec3<f32>(1.0) - mx) / max(mx, vec3<f32>(1e-4)), vec3<f32>(0.0), vec3<f32>(1.0));
  let sqrtAmp = sqrt(amp);
  let peak = -1.0 / mix(8.0, 5.0, clamp(sharpness, 0.0, 1.0));
  let w = sqrtAmp * peak;
  let rcpW = vec3<f32>(1.0) / (vec3<f32>(1.0) + 4.0 * w);
  return clamp((b * w + d * w + f * w + h * w + e) * rcpW, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let rect = params.drawRect;
  let localUv = (in.screenUv - rect.xy) / max(rect.zw, vec2<f32>(1e-5));
  if (localUv.x < 0.0 || localUv.x > 1.0 || localUv.y < 0.0 || localUv.y > 1.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  var uv = localUv;
  if (params.fx.x > 0.5) {
    uv.x = 1.0 - uv.x;
  }
  if (params.fx.y > 0.5) {
    uv.y = 1.0 - uv.y;
  }
  uv = rotateUv(uv, i32(params.canvasMeta.w + 0.5));

  var rgb = applyCas(uv, params.fx.z, max(params.quant.yz, vec2<f32>(1.0)));

  let ditherMode = i32(params.fx.w + 0.5);
  if (ditherMode > 0) {
    let q = max(1.0, params.quant.x);
    let px = in.screenUv * params.canvasMeta.xy;
    let frameIdx = params.canvasMeta.z;
    var n = 0.0;
    if (ditherMode == 1) {
      let tx = i32(px.x) & 63;
      let ty = i32(px.y) & 63;
      let b0 = textureLoad(blueNoiseTex, vec2<i32>(tx, ty), 0).r;
      let b1 = fract(b0 + (frameIdx % 64.0) * 0.61803398875);
      let b2 = fract(b0 + ((frameIdx + 17.0) % 64.0) * 0.75487766625);
      n = b1 + b2 - 1.0;
    } else if (ditherMode == 2) {
      let n0 = ign(px + vec2<f32>(frameIdx * 1.618, frameIdx * 0.754));
      let n1 = ign(px + vec2<f32>(frameIdx * 2.313 + 7.1, frameIdx * 1.132 + 3.7));
      n = n0 + n1 - 1.0;
    } else {
      n = bayer8(vec2<i32>(i32(px.x), i32(px.y)));
    }
    rgb = clamp(rgb + vec3<f32>(n / q), vec3<f32>(0.0), vec3<f32>(1.0));
  }

  return vec4<f32>(rgb, 1.0);
}
`;
