// Fluid orb shader: domain-warped fractal noise inside a circle, with soft
// spherical shading and film grain. Plain WebGL, no libraries.

export const VERTEX = /* glsl */ `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

export const FRAGMENT = /* glsl */ `
precision PRECISION float;
varying vec2 vUv;
uniform float uGrain;   // film grain strength (off on GPUs without high precision)

uniform float uTime;     // flow phase (advances faster when active)
uniform float uWarp;     // how strongly the liquid folds
uniform float uEnergy;   // 0..1, voice / activity level
uniform vec2  uPx;       // canvas size in px (for grain + AA)
uniform vec3  uDeep;
uniform vec3  uMid;
uniform vec3  uLight;
uniform vec3  uGlow;

// Film grain only (any input): multiplies by large numbers, fine at high precision
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Lattice hash for the noise: whole numbers below 289 and exact arithmetic, so every GPU
// (including ones that quietly drop precision, like recent Pixels) gets the same value for a cell.
// Without this, neighbouring pixels disagree and the liquid breaks into sharp shards.
float permute(float x) { return mod((x * 34.0 + 1.0) * x, 289.0); }
float cell(vec2 i) { return permute(permute(i.x) + i.y) / 289.0; }

float noise(vec2 p) {
  p = mod(p, 289.0);             // the lattice repeats every 289 cells, so this wrap is seamless
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 j = mod(i + 1.0, 289.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cell(i), cell(vec2(j.x, i.y)), u.x),
             mix(cell(vec2(i.x, j.y)), cell(j), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 1.9 + 3.1;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = vUv;                 // -1..1
  float d = length(uv);
  float edge = 1.5 / uPx.x;      // ~1.5px anti-aliasing
  float alpha = 1.0 - smoothstep(1.0 - edge * 2.0, 1.0, d);
  if (alpha <= 0.0) discard;

  float t = uTime;

  // Slight spherical bulge so the liquid feels wrapped on a ball, then a slow
  // swirl + drift so colour masses travel across the sphere instead of
  // morphing in place.
  float ang = t * 0.55 + 0.25 * sin(t * 0.4);
  mat2 swirl = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
  vec2 p = swirl * (uv * (1.0 + 0.3 * d * d) * 0.72) + vec2(sin(t * 0.7), cos(t * 0.53)) * 0.9;

  // Two levels of domain warping
  vec2 q = vec2(fbm(p + vec2(0.0, t * 0.9)),
                fbm(p + vec2(5.2, 1.3) - t * 0.7));
  vec2 r = vec2(fbm(p + uWarp * q + vec2(1.7, 9.2) + t * 1.1),
                fbm(p + uWarp * q + vec2(8.3, 2.8) - t * 0.8));
  float f = fbm(p + uWarp * r);

  // Colour the folds: large soft bands of colour, highlights on the crests
  float fn = clamp((f - 0.23) / 0.22, 0.0, 1.0);   // f sits in ~0.23..0.45: stretch to 0..1
  vec3 col = mix(uDeep, uMid, smoothstep(-0.1, 0.75, fn));
  col = mix(col, uLight, smoothstep(0.3, 1.05, fn + 0.5 * (q.y - 0.45)));
  col = mix(col, uGlow, smoothstep(0.42, 0.75, r.y) * (0.4 + 0.5 * uEnergy));

  // Soft sphere lighting: lit from top-left, darker rim
  float light = clamp(dot(normalize(vec3(uv, sqrt(max(0.0, 1.0 - d * d)))), normalize(vec3(-0.45, 0.55, 0.7))), 0.0, 1.0);
  col *= 0.86 + 0.24 * light;
  col *= 1.0 - 0.16 * smoothstep(0.75, 1.0, d);

  // Film grain
  float g = hash(gl_FragCoord.xy + fract(t * 7.0) * 100.0) - 0.5;
  col += g * uGrain;

  gl_FragColor = vec4(col * alpha, alpha);
}
`

// Colour palettes (deep, mid, light, glow)
export const PALETTES = {
  ocean: ['#1e3a8a', '#2f7bf5', '#7dd3fc', '#eaf8ff'],
  ember: ['#a3240a', '#ec5418', '#f9a066', '#ffe4c8'],
}
