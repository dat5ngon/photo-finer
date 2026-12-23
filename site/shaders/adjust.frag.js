// One pass: bilateral denoise, unsharp-mask sharpen, then exposure, contrast and saturation.
export default `#version 300 es
precision highp float;

uniform sampler2D u_image;
uniform vec2 u_texel;
uniform float u_exposure;   // EV stops, -2..2
uniform float u_contrast;   // -1..1
uniform float u_saturation; // -1..1
uniform float u_sharpen;    // 0..2
uniform float u_denoise;    // 0..1
uniform bool u_bypass;

in vec2 v_uv;
out vec4 outColor;

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// See-through parts become white. Image colors arrive already multiplied by their opacity.
vec3 colorAt(vec2 uv) {
  vec4 s = texture(u_image, uv);
  return s.rgb + (1.0 - s.a);
}

vec3 tap(int x, int y) {
  return colorAt(v_uv + vec2(float(x), float(y)) * u_texel);
}

void main() {
  vec3 center = colorAt(v_uv);
  if (u_bypass) {
    outColor = vec4(center, 1.0);
    return;
  }

  vec3 c = center;

  if (u_denoise > 0.0) {
    // 5x5 bilateral: weights fall off with distance and with color difference.
    float sigmaR = mix(0.03, 0.2, u_denoise);
    float invR = 1.0 / (2.0 * sigmaR * sigmaR);
    vec3 sum = vec3(0.0);
    float wsum = 0.0;
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        vec3 s = tap(x, y);
        vec3 d = s - center;
        float w = exp(-float(x * x + y * y) / 8.0 - dot(d, d) * invR);
        sum += s * w;
        wsum += w;
      }
    }
    c = mix(center, sum / wsum, u_denoise);
  }

  if (u_sharpen > 0.0) {
    // 3x3 Gaussian blur of the source; add back the detail it removes.
    vec3 blur = (tap(-1, -1) + tap(1, -1) + tap(-1, 1) + tap(1, 1)) * 0.0625
              + (tap(0, -1) + tap(-1, 0) + tap(1, 0) + tap(0, 1)) * 0.125
              + center * 0.25;
    c += u_sharpen * (c - blur);
  }

  // Exposure in linear light, the rest in display space.
  c = toSrgb(toLinear(clamp(c, 0.0, 1.0)) * exp2(u_exposure));
  c = (c - 0.5) * (1.0 + u_contrast) + 0.5;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, 1.0 + u_saturation);

  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;
