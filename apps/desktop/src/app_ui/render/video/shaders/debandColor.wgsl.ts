/**
 * Pass 1 着色器：源分辨率空间去色带（libplacebo/flash3kyuu 风格）+ TV/PC 色彩范围校正 + 16-bit 浮点调色。
 * 零拷贝消费 `texture_external`（来自 `device.importExternalTexture({ source: video })`），输出至 `rgba16float`。
 */

export const DEBAND_COLOR_WGSL = /* wgsl */ `
struct DebandColorParams {
  // x: srcW, y: srcH, z: frameIndex, w: iterations (0 = off, 1..4)
  srcMeta: vec4<f32>,
  // x: threshold (0..1), y: range (px), z: grain (0..1), w: rangeMode (0=none, 1=tv->pc, 2=pc->tv)
  deband: vec4<f32>,
  // x: brightness, y: contrast, z: saturation, w: hueRad
  colorA: vec4<f32>,
  // x: gammaExp, y: enhanceEnabled (0/1), z: unused, w: unused
  colorB: vec4<f32>,
};

@group(0) @binding(0) var videoTex: texture_external;
@group(0) @binding(1) var linearSamp: sampler;
@group(0) @binding(2) var<uniform> params: DebandColorParams;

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

fn hash12(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn applyColorRange(rgb: vec3<f32>, mode: f32) -> vec3<f32> {
  if (mode > 0.5 && mode < 1.5) {
    // TV (16..235) -> PC (0..255)
    return clamp((rgb - vec3<f32>(16.0 / 255.0)) * (255.0 / 219.0), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  if (mode >= 1.5) {
    // PC (0..255) -> TV (16..235)
    return rgb * (219.0 / 255.0) + vec3<f32>(16.0 / 255.0);
  }
  return rgb;
}

fn applyHueRotate(rgb: vec3<f32>, angle: f32) -> vec3<f32> {
  let c = cos(angle);
  let s = sin(angle);
  let k = vec3<f32>(0.57735027);
  return rgb * c + cross(k, rgb) * s + k * dot(k, rgb) * (1.0 - c);
}

fn applyFloatColorGrade(rgbIn: vec3<f32>) -> vec3<f32> {
  var rgb = rgbIn;
  let brightness = params.colorA.x;
  let contrast = params.colorA.y;
  let saturation = params.colorA.z;
  let hueRad = params.colorA.w;
  let gammaExp = params.colorB.x;

  rgb = rgb * brightness;
  rgb = (rgb - vec3<f32>(0.5)) * contrast + vec3<f32>(0.5);

  let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3<f32>(luma), rgb, saturation);

  if (abs(hueRad) > 0.001) {
    rgb = applyHueRotate(rgb, hueRad);
  }
  rgb = max(rgb, vec3<f32>(0.0));
  if (abs(gammaExp - 1.0) > 0.001) {
    rgb = pow(rgb, vec3<f32>(gammaExp));
  }
  return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let base = textureSampleBaseClampToEdge(videoTex, linearSamp, in.uv);
  var rgb = base.rgb;

  let srcSize = max(params.srcMeta.xy, vec2<f32>(1.0));
  let invSize = 1.0 / srcSize;
  let frameIdx = params.srcMeta.z;
  let iters = i32(params.srcMeta.w + 0.5);

  if (iters > 0) {
    let baseThreshold = params.deband.x;
    let baseRange = params.deband.y;
    let grainAmt = params.deband.z;
    let seed = in.uv * srcSize + vec2<f32>(frameIdx * 0.75487766, frameIdx * 0.56984029);

    var acc = rgb;
    for (var i = 1; i <= 4; i = i + 1) {
      if (i > iters) {
        break;
      }
      let fi = f32(i);
      let randAngle = hash12(seed + vec2<f32>(fi * 17.3, fi * 29.1)) * 6.2831853;
      let randDist = hash12(seed + vec2<f32>(fi * 43.7, fi * 11.9)) * baseRange * fi;
      let dir = vec2<f32>(cos(randAngle), sin(randAngle)) * randDist * invSize;
      let ortho = vec2<f32>(-dir.y, dir.x);

      let s0 = textureSampleBaseClampToEdge(videoTex, linearSamp, in.uv + dir).rgb;
      let s1 = textureSampleBaseClampToEdge(videoTex, linearSamp, in.uv - dir).rgb;
      let s2 = textureSampleBaseClampToEdge(videoTex, linearSamp, in.uv + ortho).rgb;
      let s3 = textureSampleBaseClampToEdge(videoTex, linearSamp, in.uv - ortho).rgb;

      let avg = (s0 + s1 + s2 + s3) * 0.25;
      let diffAvg = abs(acc - avg);
      let maxDiffAvg = max(diffAvg.r, max(diffAvg.g, diffAvg.b));

      // 对称二阶梯度保护：避免模糊锐利边缘或字幕纹理
      let dPair0 = abs((s0 + s1) * 0.5 - acc);
      let dPair1 = abs((s2 + s3) * 0.5 - acc);
      let maxPair = max(
        max(dPair0.r, max(dPair0.g, dPair0.b)),
        max(dPair1.r, max(dPair1.g, dPair1.b)),
      );

      let thr = baseThreshold / fi;
      let w0 = 1.0 - smoothstep(thr * 0.45, thr, maxDiffAvg);
      let w1 = 1.0 - smoothstep(thr * 0.55, thr * 1.15, maxPair);
      let blend = clamp(w0 * w1, 0.0, 1.0);
      acc = mix(acc, avg, blend);
    }

    if (grainAmt > 0.0001) {
      let g0 = hash12(seed + vec2<f32>(3.1, 7.7));
      let g1 = hash12(seed + vec2<f32>(19.3, 5.2));
      let tri = (g0 + g1 - 1.0) * grainAmt;
      acc = acc + vec3<f32>(tri);
    }
    rgb = clamp(acc, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  rgb = applyColorRange(rgb, params.deband.w);

  if (params.colorB.y > 0.5) {
    rgb = applyFloatColorGrade(rgb);
  }

  return vec4<f32>(rgb, 1.0);
}
`;
