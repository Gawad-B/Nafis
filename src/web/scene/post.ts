// The finishing pass. The scene is drawn into a picture with four samples per pixel; at half size the
// shading in corners (from depth) and the glow of lamps and windows are worked out; then all is put
// together with a slight vignette. The first picture already holds the final colours (tone mapped), so
// status colours come through exactly. The last step writes a fully opaque canvas.
import * as THREE from 'three';
import type { Trash } from './kit';

const VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

const GATHER = `
  uniform sampler2D tColour, tDepth;
  uniform mat4 unproject;
  uniform vec2 texel;
  uniform float focal, aspect, useAo;
  varying vec2 vUv;
  // Half a pixel here lies on the corner of four depth texels. Read one at its centre and rebuild the
  // point from that same centre, or depth and position disagree row by row and flat floors get stripes.
  vec3 at(vec2 uv) {
    // The quarter keeps floor() well away from the boundary, where rounding would differ row by row.
    uv = (floor(uv / texel + 0.25) + 0.5) * texel;
    vec4 p = unproject * vec4(vec3(uv, texture2D(tDepth, uv).x) * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
  void main() {
    float ao = 1.0;
    if (useAo > 0.5 && texture2D(tDepth, vUv).x < 1.0) {
      vec3 p = at(vUv);
      vec3 r = at(vUv + vec2(texel.x, 0.0)) - p, l = p - at(vUv - vec2(texel.x, 0.0));
      vec3 u = at(vUv + vec2(0.0, texel.y)) - p, d = p - at(vUv - vec2(0.0, texel.y));
      // The nearer neighbour of each pair, so an edge does not tilt the surface.
      vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
      // Short and light, or close to the camera every locker and screen throws a dark cloud on its wall.
      const float RADIUS = 0.5;
      float reach = min(RADIUS * focal * 0.5 / -p.z, 0.035);
      float turn = fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.0058)))) * 6.283;
      float hidden = 0.0;
      for (int i = 0; i < 10; i++) {
        float a = turn + float(i) * 2.39996;
        vec3 v = at(vUv + vec2(cos(a) / aspect, sin(a)) * reach * sqrt((float(i) + 0.6) / 10.0)) - p;
        float far = length(v);
        // Something well in front of the point is another object, not a corner: without this every locker
        // and screen has a dark halo on the wall behind it.
        hidden += max(0.0, dot(n, v) / (far + 0.001) - 0.14) * (1.0 - smoothstep(RADIUS * 0.6, RADIUS * 1.3, far))
          * (1.0 - smoothstep(0.16, 0.34, v.z));
      }
      ao = 1.0 - clamp(hidden * 0.2, 0.0, 0.6);
    }
    // Only bright, warm light glows: white sheets and walls do not.
    vec3 c = texture2D(tColour, vUv).rgb;
    float bright = dot(c, vec3(0.21, 0.72, 0.07));
    vec3 glow = c * smoothstep(0.62, 0.92, bright) * smoothstep(0.14, 0.38, c.r - c.b);
    gl_FragColor = vec4(glow, ao);
  }`;

const BLUR = `
  uniform sampler2D tColour;
  uniform vec2 along;
  varying vec2 vUv;
  void main() {
    vec4 sum = texture2D(tColour, vUv) * 0.29;
    sum += (texture2D(tColour, vUv + along * 1.38) + texture2D(tColour, vUv - along * 1.38)) * 0.285;
    sum += (texture2D(tColour, vUv + along * 3.23) + texture2D(tColour, vUv - along * 3.23)) * 0.07;
    gl_FragColor = sum;
  }`;

const JOIN = `
  uniform sampler2D tColour, tNear, tWide;
  varying vec2 vUv;
  void main() {
    vec4 near = texture2D(tNear, vUv);
    vec3 col = texture2D(tColour, vUv).rgb * mix(1.0, near.a, 0.85);
    vec3 glow = near.rgb * 0.35 + texture2D(tWide, vUv).rgb * 0.75;
    col += glow * (1.0 - col);
    vec2 off = (vUv - 0.5) * vec2(1.25, 1.35);
    col *= 1.0 - 0.3 * smoothstep(0.45, 0.95, length(off));
    // A trace of noise keeps the dusk gradients from banding.
    col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    gl_FragColor = vec4(col, 1.0);
  }`;

export class Post {
  private main: THREE.WebGLRenderTarget;
  private half: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private quarter: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private gather: THREE.ShaderMaterial;
  private blur: THREE.ShaderMaterial;
  private join: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private size = new THREE.Vector2();

  constructor(private renderer: THREE.WebGLRenderer, trash: Trash) {
    const target = (options: THREE.RenderTargetOptions = {}) =>
      trash.keep(new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, ...options }));
    this.main = target({ depthBuffer: true, samples: 4, depthTexture: trash.keep(new THREE.DepthTexture(1, 1)) });
    this.main.texture.colorSpace = THREE.SRGBColorSpace;
    // Same format as the multisample buffer, or the samples cannot be combined into it.
    this.main.texture.internalFormat = 'RGBA8';
    // three tone maps and encodes only for the screen and for headset targets. Marked as one, this
    // target receives exactly what the screen would, custom "not tone mapped" colours included.
    (this.main as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    this.half = [target(), target()];
    this.quarter = [target(), target()];
    const shader = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      trash.keep(new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false }));
    this.gather = shader(GATHER, {
      tColour: { value: this.main.texture }, tDepth: { value: this.main.depthTexture }, unproject: { value: new THREE.Matrix4() },
      texel: { value: new THREE.Vector2() }, focal: { value: 1 }, aspect: { value: 1 }, useAo: { value: 1 },
    });
    this.blur = shader(BLUR, { tColour: { value: null }, along: { value: new THREE.Vector2() } });
    this.join = shader(JOIN, {
      tColour: { value: this.main.texture }, tNear: { value: this.half[0].texture }, tWide: { value: this.quarter[1].texture },
    });
    this.quad = new THREE.Mesh(trash.keep(new THREE.PlaneGeometry(2, 2)), this.gather);
    this.quad.frustumCulled = false;
  }

  private fit() {
    const { x, y } = this.renderer.getDrawingBufferSize(this.size);
    if (this.main.width === x && this.main.height === y) return;
    this.main.setSize(x, y);
    for (const t of this.half) t.setSize(Math.ceil(x / 2), Math.ceil(y / 2));
    for (const t of this.quarter) t.setSize(Math.ceil(x / 4), Math.ceil(y / 4));
  }

  private pass(material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.quad, this.flat);
  }

  private soften(from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget, x: number, y: number) {
    this.blur.uniforms.tColour.value = from.texture;
    (this.blur.uniforms.along.value as THREE.Vector2).set(x, y);
    this.pass(this.blur, to);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ao: boolean) {
    this.fit();
    // Count the whole frame, not only the last pass.
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    this.renderer.setRenderTarget(this.main);
    this.renderer.render(scene, camera);

    const u = this.gather.uniforms;
    (u.unproject.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (u.texel.value as THREE.Vector2).set(1 / this.main.width, 1 / this.main.height);
    u.focal.value = camera.projectionMatrix.elements[5];
    u.aspect.value = this.main.width / this.main.height;
    u.useAo.value = ao ? 1 : 0;
    const [a, b] = this.half;
    const [c, d] = this.quarter;
    this.pass(this.gather, a);
    this.soften(a, b, 1 / a.width, 0);
    this.soften(b, a, 0, 1 / a.height);
    // The wide halo, from a quarter of the size.
    this.soften(a, c, 2 / c.width, 0);
    this.soften(c, d, 0, 2 / c.height);
    this.pass(this.join, null);
  }
}
