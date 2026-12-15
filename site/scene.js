// Four worlds drawn with three.js: 0 igloo valley, 1 floating ice, 2 glacier water, 3 pedestal.
// Models come from assets/src/make_assets.py (Blender); everything else is built here.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------- value noise in JS (terrain) ----------
function hash2(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function noise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function fbm2(x, y, o) { let s = 0, a = 0.5, n = 0; for (let i = 0; i < o; i++) { s += a * noise2(x, y); n += a; x = x * 2.03 + 17.1; y = y * 2.03 + 9.2; a *= 0.5; } return s / n; }
function ridged2(x, y, o) { let s = 0, a = 0.5, n = 0; for (let i = 0; i < o; i++) { s += a * (1 - Math.abs(noise2(x, y) * 2 - 1)); n += a; x = x * 2.1 + 5.3; y = y * 2.1 + 1.7; a *= 0.5; } return s / n; }

// ---------- GLSL shared by the patched materials ----------
const GNOISE = `
float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z); }
float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 x){ vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1,0)), f.x), mix(h2(i + vec2(0,1)), h2(i + vec2(1,1)), f.x), f.y); }
float fbm2g(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * n2(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
`;
const GFOG = `
uniform vec3 uFogA; uniform vec3 uFogU; uniform float uDensA; uniform float uDensU; uniform float uWater; uniform float uHeightK; uniform float uTime;
vec3 applyFog(vec3 col, vec3 wp){
  vec3 cp = cameraPosition; float d = length(wp - cp);
  if (uWater > 0.5 && wp.y < 0.0){
    float tw = cp.y > 0.0 ? d * (-wp.y) / max(cp.y - wp.y, 1e-3) : d;   // the part of the ray that is in water
    float depth = -wp.y;
    col *= exp(-depth * vec3(0.05, 0.016, 0.011));                       // red goes first, then green
    vec3 deep = uFogU * exp(-max(-cp.y, 0.0) * 0.028);
    return mix(deep, col, exp(-uDensU * tw));
  }
  float hk = uHeightK > 0.0 ? mix(0.4, 1.8, exp(-max(wp.y, 0.0) * uHeightK)) : 1.0;   // thicker near the ground
  return mix(col, uFogA, 1.0 - exp(-uDensA * d * hk));
}
float caustic(vec2 p, float t){
  vec2 q = p * 0.55; float c = 0.0;
  for (int i = 0; i < 3; i++){ q += vec2(sin(q.y * 1.7 + t * 0.6), cos(q.x * 1.3 - t * 0.5)) * 0.55; c += 1.0 / (1.0 + 22.0 * abs(sin(q.x) + sin(q.y))); }
  return c / 3.0;
}
`;

export function createScene(canvas, done) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false, failIfMajorPerformanceCaveat: true });
  } catch (e) { done(null); return; }
  // hardware tier from the GPU name: integrated and mobile GPUs start at lower resolution, fewer samples, smaller shadows
  const gpu = (() => { const gl = renderer.getContext(), d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? String(gl.getParameter(d.UNMASKED_RENDERER_WEBGL)) : ''; })();
  const LOW = (/intel|mali|adreno|powervr|videocore|mesa|llvmpipe|swiftshader|basic render/i.test(gpu) && !/\barc\b/i.test(gpu)) || (navigator.hardwareConcurrency || 8) <= 4;
  renderer.setClearColor(0xc9ced5, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;   // only the igloo casts shadows: redraw them when a block moves, not every frame
  renderer.shadowMap.needsUpdate = true;
  const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 900);
  const FOG = {
    uFogA: { value: new THREE.Color(0xc9ced6) }, uFogU: { value: new THREE.Color(0x0b4a5a) },
    uDensA: { value: 0.02 }, uDensU: { value: 0.05 }, uWater: { value: 0 }, uHeightK: { value: 0 }, uTime: { value: 0 }
  };
  const PATCH = { uCaust: { value: 0 } };

  // one patch for every lit material: per-world fog, snow bump, rim light, caustics under water
  function patch(mat, o = {}) {
    const key = JSON.stringify(o);
    mat.customProgramCacheKey = () => 'p' + key;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, FOG, PATCH, {
        uBump: { value: new THREE.Vector2(...(o.bump || [1, 0])) },
        uRim: { value: new THREE.Color(...(o.rim || [0, 0, 0])) }
      });
      const R = o.rough, OBJ = R && R.obj;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;' + (OBJ ? '\nvarying vec3 vOPos;' : ''))
        .replace('#include <fog_vertex>', 'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;' + (OBJ ? ' vOPos = transformed;' : ''));
      let f = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform vec2 uBump; uniform vec3 uRim; uniform float uCaust;\n' + (OBJ ? 'varying vec3 vOPos; uniform mat4 modelMatrix;\n' : '') + GNOISE + GFOG + (R ? `
float rO(vec3 q, float f, float w){ float k = 1.0 - smoothstep(0.2, 0.5, w * f); return k > 0.0 ? mix(0.5, n3(q), k) : 0.5; }
float rH(vec3 q, float w){ float r = 1.0 - abs(n3(q * 0.6 + 4.0) * 2.0 - 1.0);
  return 0.42 * n3(q) + 0.24 * rO(q * 2.17 + 3.1, 2.17, w) + 0.13 * rO(q * 4.63 + 7.3, 4.63, w) + 0.07 * rO(q * 9.8 + 1.7, 9.8, w) + 0.04 * rO(q * 21.0, 21.0, w) + 0.2 * r * r * r; }` : ''));
      if (o.bump && f.includes('#include <normal_fragment_maps>')) {
        f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec3 q = vWPos * uBump.x; float e = 0.06;
    vec3 g = vec3(n3(q + vec3(e,0,0)) - n3(q - vec3(e,0,0)), n3(q + vec3(0,e,0)) - n3(q - vec3(0,e,0)), n3(q + vec3(0,0,e)) - n3(q - vec3(0,0,e)));
    q *= 3.1;
    g += 0.45 * vec3(n3(q + vec3(e,0,0)) - n3(q - vec3(e,0,0)), n3(q + vec3(0,e,0)) - n3(q - vec3(0,e,0)), n3(q + vec3(0,0,e)) - n3(q - vec3(0,0,e)));
    g = mat3(viewMatrix) * g;
    normal = normalize(normal - uBump.y * (g - normal * dot(g, normal)));
  }`);
      }
      if (R) f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec3 q = ${OBJ ? 'vOPos' : 'vWPos'} * ${R.s.toFixed(3)}; float e = 0.05, w = length(fwidth(q)) * ${LOW ? '2.0' : '1.0'};
    float h0 = rH(q, w);
    vec3 g = vec3(rH(q + vec3(e,0,0), w) - h0, rH(q + vec3(0,e,0), w) - h0, rH(q + vec3(0,0,e), w) - h0) / e;
    g = mat3(viewMatrix) * ${OBJ ? 'normalize(mat3(modelMatrix) * g + 1e-5) * length(g)' : 'g'};
    normal = normalize(normal - ${R.a.toFixed(3)} * (g - normal * dot(g, normal)));
    diffuseColor.rgb *= 1.0 + ${R.c.toFixed(3)} * (h0 - 0.5) * 2.0;   // cavities darker, ridges catch the light
  }`);
      if (o.frost) f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec3 nw = (vec4(normal, 0.0) * viewMatrix).xyz;
    float fn = 0.6 * n3(vWPos * 13.0) + 0.4 * n3(vWPos * 41.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.82, 0.86), smoothstep(0.5, 0.95, nw.y) * (0.35 + 0.4 * fn));
  }`);
      const extra = (o.rim ? 'gl_FragColor.rgb += uRim * pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 3.0);\n' : '') +
        (o.caustic ? '{ vec3 nw = (vec4(normal, 0.0) * viewMatrix).xyz; if (vWPos.y < 0.0) gl_FragColor.rgb += uCaust * caustic(vWPos.xz + vWPos.y * 0.3, uTime) * (0.35 + 0.65 * max(nw.y, 0.0)) * exp(vWPos.y * 0.08) * vec3(0.55, 0.85, 0.9); }\n' : '');
      f = f.replace('#include <fog_fragment>', extra + 'gl_FragColor.rgb = applyFog(gl_FragColor.rgb, vWPos);');
      sh.fragmentShader = f;
    };
    return mat;
  }

  // ---------- sky / backdrop spheres and environment maps ----------
  function backdrop(frag, uniforms = {}) {
    const m = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: Object.assign({ uTime: FOG.uTime }, uniforms),
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }',
      fragmentShader: 'varying vec3 vD; uniform float uTime;\n' + GNOISE + frag
    });
    const s = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), m);
    s.frustumCulled = false; s.renderOrder = -10;
    return s;
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  function envFrom(objects) {
    const sc = new THREE.Scene();
    objects.forEach((o) => sc.add(o));
    const rt = pmrem.fromScene(sc, 0.02, 0.1, 600);
    return rt.texture;
  }
  function glowPanel(w, h, pos, look, c) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c, c, c), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(...look); return m;
  }

  const worlds = [];
  const loader = new GLTFLoader();
  const load = (u) => new Promise((res, rej) => loader.load(u, (g) => res(g), undefined, rej));

  Promise.all([load('assets/models/igloo.glb'), load('assets/models/ice.glb'), load('assets/models/iceberg.glb'), document.fonts ? document.fonts.ready : 0])
    .then(([gIgloo, gIce, gBerg]) => {
      const geo = {};
      [gIgloo, gIce, gBerg].forEach((g) => g.scene.traverse((o) => { if (o.isMesh) { o.geometry.computeBoundingBox(); geo[o.name] = o.geometry; } }));
      worlds.push(buildSurface(geo), buildIce(geo), buildWater(geo), buildStage());
      return Promise.all(worlds.map((w) => renderer.compileAsync(w.scene, camera).catch(() => 0)));
    })
    .then(() => done(api))
    .catch((e) => { console.error(e); done(null); });

  // =====================================================================
  // world 0: the igloo valley
  // =====================================================================
  function terrainH(x, z) {
    const r = Math.hypot(x, z);
    // a low corridor toward the hero camera (azimuth -0.8 from +z) so it never sits inside a hill
    const da = Math.abs(Math.atan2(Math.sin(Math.atan2(x, z) + 0.8), Math.cos(Math.atan2(x, z) + 0.8)));
    const open = 1 - (1 - sstep(0.45, 1.0, da)) * (1 - sstep(15, 24, r));
    let h = (fbm2(x * 0.16, z * 0.16, 3) - 0.5) * 0.45 * sstep(2.7, 5.5, r);
    h += Math.pow(fbm2(x * 0.06 + 3.1, z * 0.06 + 7.7, 4), 1.3) * 9.0 * sstep(5, 16, r) * open;
    h += Math.pow(ridged2(x * 0.035 + 1.3, z * 0.035 + 4.1, 5), 2.0) * 17.0 * sstep(9, 28, r);
    h += Math.pow(ridged2(x * 0.13 + 5.2, z * 0.13 + 2.7, 4), 2.0) * 2.2 * sstep(6, 18, r) * (0.3 + 0.7 * open);   // gullies and spurs on the slopes
    h += (fbm2(x * 0.55, z * 0.55, 2) - 0.5) * 0.4 * sstep(3.5, 9, r);
    h += Math.pow(ridged2(x * 0.32 + 9.1, z * 0.32 + 3.3, 3), 3.0) * 0.9 * sstep(9, 22, r);   // rocky outcrops and wind-cut ledges
    return h - 0.02;
  }
  function buildSurface(geo) {
    const scene = new THREE.Scene();
    const W = { scene, fog: { a: 0xb9bfc7, densA: 0.0042, heightK: 0.0, water: 0 } };
    const sky = backdrop(`void main(){
      float y = vD.y;
      vec3 top = vec3(0.5, 0.53, 0.58), hor = vec3(0.74, 0.76, 0.8);
      vec3 c = mix(hor, top, smoothstep(0.0, 0.55, y));
      c += 0.04 * (fbm2g(vD.xz / max(y + 0.25, 0.1) * 2.0 + vec2(uTime * 0.01, 0.0)) - 0.5) * smoothstep(0.02, 0.2, y);
      c = mix(c, hor * 0.97, smoothstep(0.0, -0.2, y));
      gl_FragColor = vec4(c, 1.0);
    }`);
    scene.add(sky);
    scene.environment = envFrom([backdrop(`void main(){ float y = vD.y; vec3 c = mix(vec3(0.55,0.57,0.6), vec3(0.95,0.97,1.0), smoothstep(-0.3, 0.8, y)); gl_FragColor = vec4(c, 1.0); }`)]);
    scene.environmentIntensity = 0.35;

    const hemi = new THREE.HemisphereLight(0xd8dee6, 0x343a42, 0.38); scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfdfdff, 3.0);
    sun.position.set(-10, 7, -4); sun.castShadow = true;
    sun.shadow.mapSize.set(LOW ? 1024 : 2048, LOW ? 1024 : 2048);
    Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; sun.shadow.radius = 5;
    scene.add(sun);

    // terrain: generated here so it can be big without a big download
    const S = 260, N = 340, pos = new Float32Array((N + 1) * (N + 1) * 3), col = new Float32Array((N + 1) * (N + 1) * 3), idx = [];
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      // denser rows near the igloo: warp the grid toward the centre
      const u = i / N * 2 - 1, v = j / N * 2 - 1;
      const x = Math.sign(u) * Math.pow(Math.abs(u), 1.6) * S / 2, z = Math.sign(v) * Math.pow(Math.abs(v), 1.6) * S / 2;
      const k = (j * (N + 1) + i) * 3;
      pos[k] = x; pos[k + 1] = terrainH(x, z); pos[k + 2] = z;
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    tg.setIndex(idx); tg.computeVertexNormals();
    const nrm = tg.attributes.normal.array;
    for (let k = 0; k < pos.length; k += 3) {
      const slope = 1 - nrm[k + 1], x = pos[k], z = pos[k + 2];
      const n = fbm2(x * 0.3, z * 0.3, 3);
      const rock = sstep(0.12, 0.34, slope + (n - 0.5) * 0.35) * sstep(4, 7, Math.hypot(x, z));
      const snow = 0.44 + 0.1 * fbm2(x * 0.9 + 3, z * 0.9, 2);
      const r = 0.2 + 0.08 * n;
      const c = snow + (r - snow) * rock * 0.85;
      col[k] = c * 0.98; col[k + 1] = c * 0.99; col[k + 2] = c * 1.02;
    }
    tg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const terrain = new THREE.Mesh(tg, patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 }), { rough: { s: 1.8, a: 0.5, c: 0.28 } }));
    terrain.receiveShadow = true;
    scene.add(terrain);

    // the igloo: cut snow bricks, straight walls under a dome, an arched tunnel; light leaks through every seam
    const igloo = new THREE.Group(); scene.add(igloo);
    // frost on the brick edges, baked once per brick shape as vertex colour
    for (let i = 0; i < 6; i++) {
      const g = geo['block_' + i]; if (g.userData.frost) continue;
      g.computeBoundingBox(); const bb = g.boundingBox, c = bb.getCenter(new THREE.Vector3()), e = bb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      const P = g.attributes.position, C = new Float32Array(P.count * 3);
      for (let k = 0; k < P.count; k++) {
        const f = [P.getX(k) - c.x, P.getY(k) - c.y, P.getZ(k) - c.z].map((v, j) => sstep(e.getComponent(j) - 0.06, e.getComponent(j) - 0.004, Math.abs(v)));
        const edge = Math.max(f[0] * f[1], f[1] * f[2], f[0] * f[2]);
        const n = noise2(P.getX(k) * 23 + i * 7, P.getY(k) * 23 + P.getZ(k) * 17);
        const v = 0.12 + 0.05 * n + 0.62 * Math.pow(edge, 0.9) * (0.6 + 0.4 * n);
        C[k * 3] = v; C[k * 3 + 1] = v * 1.01; C[k * 3 + 2] = v * 1.04;
      }
      g.setAttribute('color', new THREE.BufferAttribute(C, 3)); g.userData.frost = 1;
    }
    const blockMat = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }), { rough: { s: 11, a: 0.11, c: 0.32, obj: 1 }, frost: 1 });
    const R = 1.62, CH = 0.43, WALL = 3, Y0 = WALL * CH, HD = 1.2, blocks = [];
    const BW = 0.6, BH = 0.36;
    const rng = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
    function place(posV, x, y, z, sx, sy, sz) {
      const g = geo['block_' + Math.floor(rng() * 6)];
      const m = new THREE.Mesh(g, blockMat);
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
      m.rotateZ((rng() - 0.5) * 0.035); m.rotateX((rng() - 0.5) * 0.03);   // hand-laid, not machined
      m.position.copy(posV).addScaledVector(z, (rng() - 0.5) * 0.025); m.scale.set(sx, sy, sz);
      m.castShadow = m.receiveShadow = true;
      m.userData = { p0: m.position.clone(), q0: m.quaternion.clone(), n: z.clone(), ax: x.clone(), lift: 0, v: 0, ph: rng() * 6.28, wob: (rng() - 0.5) };
      igloo.add(m); blocks.push(m);
      return m;
    }
    const RA = 0.8, SIDE = 0.48;   // tunnel half-width and side-wall height: its crown meets the third course
    function ring(y, rr, nv0, hgt, c, door) {
      const n = Math.max(4, Math.round(2 * Math.PI * rr / 0.86));
      for (let k = 0; k < n; k++) {
        const th = (k + (c % 2) * 0.5) / n * Math.PI * 2, dth = Math.atan2(Math.sin(th), Math.cos(th));
        if (door && Math.cos(th) > 0 && Math.abs(rr * Math.sin(th)) < RA * 0.72) continue;   // doorway: neighbours tuck into the tunnel, no gap
        const nv = nv0(th), t = new THREE.Vector3(Math.cos(th), 0, -Math.sin(th)), mv = new THREE.Vector3().crossVectors(nv, t);
        const pos = new THREE.Vector3(rr * Math.sin(th), y, rr * Math.cos(th)).addScaledVector(nv, -0.17);
        place(pos, t, mv, nv, (2 * Math.PI * rr / n) * 0.9 / BW, hgt * 0.86 / BH, 1);
      }
    }
    // straight walls
    for (let c = 0; c < WALL; c++) ring(CH * (c + 0.5), R, (th) => new THREE.Vector3(Math.sin(th), 0, Math.cos(th)), CH, c, true);
    // dome: a half-ellipsoid on top of the walls, courses spaced by arc length
    const DC = 3, TOPA = 0.8 * Math.PI / 2;
    for (let c = 0; c < DC; c++) {
      const p0 = c / DC * TOPA, p1 = (c + 1) / DC * TOPA, ph = (p0 + p1) / 2;
      const rr = R * Math.cos(ph), y = Y0 + HD * Math.sin(ph);
      const arc = Math.hypot(R * (Math.cos(p0) - Math.cos(p1)), HD * (Math.sin(p1) - Math.sin(p0)));
      ring(y, rr, (th) => new THREE.Vector3(Math.cos(ph) * Math.sin(th) / R, Math.sin(ph) / HD, Math.cos(ph) * Math.cos(th) / R).normalize(), arc, c + WALL, false);
    }
    // cap
    place(new THREE.Vector3(0, Y0 + HD - 0.17, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), 1.25, 1.25 * BW / BH * 0.62, 0.9);
    // tunnel: straight sides and a round vault, bricks laid along its length
    const TZ0 = Math.sqrt(R * R - RA * RA) - 0.2, TL = 2;
    for (let a = 0; a < TL; a++) {
      const z = TZ0 + (a + 0.5) * BW * 0.98, X = new THREE.Vector3(0, 0, 1);
      [-1, 1].forEach((sd) => {
        const out = new THREE.Vector3(sd, 0, 0), y = new THREE.Vector3().crossVectors(out, X);
        place(new THREE.Vector3(sd * (RA - 0.17), SIDE / 2, z), X, y, out, 0.92, SIDE * 0.88 / BH, 1);
      });
      const m = 5;
      for (let j = 0; j < m; j++) {
        const al = (j + 0.5) / m * Math.PI, out = new THREE.Vector3(Math.cos(al), Math.sin(al), 0), y = new THREE.Vector3().crossVectors(out, X);
        place(out.clone().multiplyScalar(RA - 0.17).add(new THREE.Vector3(0, SIDE, z + (a % 2 ? 0.08 : -0.04))), X, y, out, 0.92, (Math.PI * RA / m) * 0.88 / BH, 1);
      }
    }
    // the glow inside, seen through the seams: a lathe that follows the walls and dome, and a tube for the tunnel
    const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 4.6, 5.4) });
    const prof = [new THREE.Vector2(R - 0.36, 0)];
    for (let i = 0; i <= 16; i++) { const ph = i / 16 * Math.PI / 2; prof.push(new THREE.Vector2(Math.max(0.001, (R - 0.36) * Math.cos(ph)), Y0 + (HD - 0.36) * Math.sin(ph))); }
    const inner = new THREE.Mesh(new THREE.LatheGeometry(prof, 48), glowMat); igloo.add(inner);
    const tg2 = new THREE.CylinderGeometry(RA - 0.36, RA - 0.36, TL * BW + 0.4, 24, 1, true, -Math.PI / 2, Math.PI);
    const tube = new THREE.Mesh(tg2, glowMat); tube.rotation.x = Math.PI / 2; tube.position.set(0, SIDE, TZ0 + TL * BW / 2 - 0.2); igloo.add(tube);
    const tw = new THREE.Mesh(new THREE.PlaneGeometry(2 * (RA - 0.36), SIDE), glowMat); tw.position.set(0, SIDE / 2, TZ0 + TL * BW / 2 - 0.2); tw.rotation.y = Math.PI / 2;
    [-1, 1].forEach((sd) => { const w = tw.clone(); w.scale.x = (TL * BW + 0.4) / (2 * (RA - 0.36)); w.position.x = sd * (RA - 0.36); igloo.add(w); });
    const lamp = new THREE.PointLight(0xdcecff, 14, 3.4, 1.6); lamp.position.set(0, 0.8, 0.3); igloo.add(lamp);
    const spill = new THREE.PointLight(0xdcecff, 5, 2.4, 2); spill.position.set(0, 0.3, TZ0 + TL * BW + 0.5); igloo.add(spill);   // light on the snow at the tunnel mouth

    // ground mist that flows with the wind, hugging the slopes
    const HM = 192, hdat = new Uint8Array(HM * HM);
    for (let j = 0; j < HM; j++) for (let i = 0; i < HM; i++) hdat[j * HM + i] = clamp(Math.round((terrainH((i / (HM - 1) - 0.5) * 120, (j / (HM - 1) - 0.5) * 120) + 2) / 22 * 255), 0, 255);
    const htex = new THREE.DataTexture(hdat, HM, HM, THREE.RedFormat); htex.magFilter = htex.minFilter = THREE.LinearFilter; htex.needsUpdate = true;
    const mistMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: FOG.uTime, uH: { value: htex }, uY: { value: 0 }, uSeed: { value: 0 }, uCol: { value: new THREE.Color(0xe9edf2) } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'varying vec3 vW; uniform sampler2D uH; uniform float uY; uniform float uSeed; uniform vec3 uCol;\nuniform float uTime;\n' + GNOISE + `
      void main(){
        vec2 p = vW.xz;
        vec2 hu = p / 120.0 + 0.5;
        float h = texture2D(uH, hu).r * 22.0 - 2.0;
        float above = uY - h;
        float hug = smoothstep(0.0, 0.2, above) * (1.0 - smoothstep(0.3, 0.8, above)) * smoothstep(2.6, 4.5, length(p));
        vec2 wind = vec2(-1.0, 0.25);
        vec2 q = p * 0.16 + wind * uTime * 0.09 + uSeed;
        float warp = fbm2g(q * 0.6 - uTime * 0.02);
        float n = fbm2g(q + warp * 1.8);
        float streak = fbm2g(vec2(dot(p, normalize(wind)) * 0.07 - uTime * 0.35, dot(p, vec2(-wind.y, wind.x)) * 0.6) + uSeed);
        float a = smoothstep(0.38, 0.85, n * 0.75 + streak * 0.45) * hug;
        float dc = length(vW - cameraPosition);
        a *= smoothstep(2.0, 6.0, dc) * (1.0 - smoothstep(12.0, 26.0, dc)) * smoothstep(0.04, 0.25, abs(normalize(vW - cameraPosition).y));
        gl_FragColor = vec4(uCol, a * 0.16);
      }`
    });
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), mistMat.clone());
      m.material.uniforms.uTime = FOG.uTime; m.material.uniforms.uH.value = htex;
      m.rotation.x = -Math.PI / 2; m.position.y = 0.12 + i * 0.4;
      m.material.uniforms.uY.value = m.position.y; m.material.uniforms.uSeed.value = i * 3.7;
      m.renderOrder = 5; scene.add(m);
    }
    // blowing snow near the ground plus a few slow flakes
    const SN = 5000, sp = new Float32Array(SN * 3), ss = new Float32Array(SN);
    for (let i = 0; i < SN; i++) { sp[i * 3] = Math.random() * 44 - 22; sp[i * 3 + 1] = Math.random() * (i < 3800 ? 1.6 : 6); sp[i * 3 + 2] = Math.random() * 44 - 22; ss[i] = i < 3800 ? 1 : 0; }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sg.setAttribute('aFast', new THREE.BufferAttribute(ss, 1));
    const snow = new THREE.Points(sg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uTime: FOG.uTime, uPx: { value: 900 } },
      vertexShader: `attribute float aFast; uniform float uTime; uniform float uPx; varying float vA;
      void main(){
        vec3 p = position;
        float sp = mix(0.5, 5.5, aFast);
        p.x = mod(p.x - uTime * sp + 22.0, 44.0) - 22.0;
        p.z = mod(p.z + uTime * sp * 0.22 + 22.0, 44.0) - 22.0;
        p.y += aFast > 0.5 ? 0.25 * sin(uTime * 2.0 + position.x) : mod(-uTime * 0.6 + position.y, 6.0) - position.y;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = mix(0.018, 0.024, 1.0 - aFast) * uPx * projectionMatrix[1][1] * 0.5 / -mv.z;
        vA = (aFast > 0.5 ? 0.45 : 0.8) * smoothstep(0.5, 2.0, -mv.z) * (1.0 - smoothstep(16.0, 26.0, -mv.z));
      }`,
      fragmentShader: 'varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard; gl_FragColor = vec4(vec3(1.0), vA * smoothstep(0.5, 0.1, r)); }'
    }));
    snow.frustumCulled = false; snow.renderOrder = 6; scene.add(snow);

    const ray = new THREE.Raycaster(), hit = new THREE.Vector3(9, 9, 9);
    let hovered = null;
    W.blocks = blocks;
    // five blocks facing the hero camera carry the headline numbers
    const view = new THREE.Vector3(Math.sin(-0.85), 0.3, Math.cos(-0.85)).normalize();
    W.anchors = blocks.filter((b) => b.userData.p0.y > 0.4 && b.userData.p0.y < 1.9 && b.userData.p0.z < R)
      .sort((a, b) => b.userData.n.dot(view) - a.userData.n.dot(view)).slice(0, 9)
      .filter((b, i) => [0, 2, 3, 5, 7].includes(i)).sort((a, b) => b.userData.p0.y - a.userData.p0.y);
    W.anchorPos = W.anchors.map(() => new THREE.Vector3());
    W.update = (u, dt) => {
      let target = null;
      if (u.hover) {
        ray.setFromCamera(new THREE.Vector2(u.ptr[0], u.ptr[1]), camera);
        const h = ray.intersectObjects(blocks, false)[0];
        if (h) { target = h.object; hit.lerp(h.point, hovered ? 0.35 : 1); }
      }
      if (target !== hovered) hovered = target;
      const t = u.time;
      let moved = false;
      blocks.forEach((b) => {
        const d = b.userData, dd = hovered ? d.p0.distanceTo(hit) : 9, was = d.lift;
        let tgt = hovered ? 0.42 * Math.pow(Math.max(0, 1 - dd / 0.95), 1.4) : 0;
        tgt += 0.05 * Math.pow(Math.max(0, Math.sin(t * 0.45 + d.ph * 3.0)), 24);   // now and then a block breathes out
        d.v += (tgt - d.lift) * 60 * dt; d.v *= Math.exp(-9 * dt); d.lift += d.v * dt;
        if (Math.abs(d.lift - was) > 1e-5) moved = true;
        b.position.copy(d.p0).addScaledVector(d.n, d.lift);
        b.quaternion.copy(d.q0);
        if (d.lift > 0.002) b.rotateOnAxis(new THREE.Vector3(1, 0, 0), d.lift * 0.5 * Math.sign(d.wob)).rotateOnAxis(new THREE.Vector3(0, 0, 1), d.lift * d.wob * 0.8);
      });
      if (moved) renderer.shadowMap.needsUpdate = true;
      const glow = 1 + (hovered ? 0.6 : 0) + 0.08 * Math.sin(t * 1.3);
      lamp.intensity += (14 * glow - lamp.intensity) * 0.1;
      glowMat.color.setRGB(4 * glow, 4.6 * glow, 5.4 * glow);
      W.anchors.forEach((b, i) => W.anchorPos[i].copy(b.position).addScaledVector(b.userData.n, 0.18));
    };
    return W;
  }

  // =====================================================================
  // world 1: grey void, chunks of ice rising and turning, a number frozen in each
  // =====================================================================
  function iceMaterial(o = {}, bump = [9, 0.12]) {
    return patch(new THREE.MeshPhysicalMaterial(Object.assign({
      color: 0xc3ccd6, metalness: 0, roughness: 0.16, transmission: 1, thickness: 0.9, ior: 1.31,
      attenuationColor: new THREE.Color(0x8f9eae), attenuationDistance: 1.4, dispersion: 0.9,
      specularIntensity: 1, envMapIntensity: 1.25
    }, o)), { bump, rim: [0.06, 0.07, 0.08] });
  }
  function textCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function textTex(c) { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; }
  // a number frozen inside: an opaque cut-out (refracted by the ice) and a faint additive copy on top (keeps it readable)
  // text on ice. The refracted copy inside the ice doubled and blurred the numbers, so readable text is drawn
  // as a clean layer on the face (normal blending, its own dark halo for contrast); onTop skips the depth test
  // for tumbling chunks whose chipped faces would otherwise cut through the glyphs
  function frozenText(tex, w, h, onTop) {
    const g = new THREE.Group();
    const b = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: !onTop, color: new THREE.Color(1.3, 1.3, 1.3) }));
    b.renderOrder = 20;
    g.add(b); g.userData = { b };
    return g;
  }
  // every glyph gets a soft dark halo so white text holds against bright ice and fog
  function halo(ctx, px) { ctx.shadowColor = 'rgba(4, 22, 30, 0.75)'; ctx.shadowBlur = px; ctx.shadowOffsetX = ctx.shadowOffsetY = 0; }
  function buildIce(geo) {
    const scene = new THREE.Scene();
    const W = { scene, fog: { a: 0x9aa2ac, densA: 0.035, heightK: 0, water: 0 } };
    scene.add(backdrop(`void main(){
      vec3 c = mix(vec3(0.36, 0.39, 0.43), vec3(0.74, 0.76, 0.8), smoothstep(-0.7, 0.8, vD.x * 0.8 + vD.y * 0.35));
      c += 0.05 * smoothstep(0.6, 1.0, n2(vec2(vD.x * 9.0 + vD.z * 3.0, 0.5))) * smoothstep(-0.4, 0.4, vD.y);
      gl_FragColor = vec4(c, 1.0);
    }`));
    scene.environment = envFrom([
      backdrop('void main(){ gl_FragColor = vec4(mix(vec3(0.18,0.2,0.23), vec3(0.8,0.83,0.87), smoothstep(-0.5, 0.9, vD.y * 0.7 + vD.x * 0.4)), 1.0); }'),
      glowPanel(30, 8, [40, 25, 20], [0, 0, 0], 5), glowPanel(10, 40, [-45, 10, 15], [0, 0, 0], 2.5), glowPanel(25, 6, [10, -30, 40], [0, 0, 0], 1.5)
    ]);
    scene.add(new THREE.HemisphereLight(0xe6ebf0, 0x50565e, 1.0));
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, 6, 5); scene.add(key);

    const mats = [0, 1, 2].map(() => iceMaterial({ thickness: 0.55, dispersion: 0.35, roughness: 0.1 }, [9, 0.05]));
    const chunks = [0, 1, 2].map((i) => { const m = new THREE.Mesh(geo['chunk_' + i], mats[i]); m.visible = false; scene.add(m); return m; });
    const glyph = [0, 1, 2].map(() => { const c = textCanvas(1024, 512); const t = textTex(c); const g = frozenText(t, 0.84, 0.42, true); return { c, t, g }; });
    glyph.forEach((g, i) => { chunks[i].add(g.g); g.g.position.z = 0.12; });
    // more ice drifting up far behind
    const deco = [];
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(geo['chunk_' + (i % 4)], iceMaterial({ roughness: 0.3 }));
      m.userData = { x: (i % 2 ? 1 : -1) * (3.5 + (i * 1.7) % 4), z: -7 - (i * 2.3) % 9, s: 0.3 + 0.25 * ((i * 0.37) % 1), sp: 0.12 + 0.06 * (i % 3), ph: i * 1.3 };
      m.scale.setScalar(m.userData.s); scene.add(m); deco.push(m);
    }
    // dust in the light
    const DN = 900, dp = new Float32Array(DN * 3);
    for (let i = 0; i < DN * 3; i++) dp[i] = (Math.random() - 0.5) * (i % 3 === 2 ? 14 : 16);
    const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
    const dust = new THREE.Points(dg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { uTime: FOG.uTime, uPx: { value: 900 } },
      vertexShader: 'uniform float uTime; uniform float uPx; varying float vA; void main(){ vec3 p = position; p.y = mod(p.y + uTime * 0.15 + 8.0, 16.0) - 8.0; vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = 0.025 * uPx * projectionMatrix[1][1] * 0.5 / -mv.z; vA = 0.5 * smoothstep(1.0, 3.0, -mv.z); }',
      fragmentShader: 'varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard; gl_FragColor = vec4(vec3(0.95), vA * smoothstep(0.5, 0.0, r)); }'
    }));
    dust.frustumCulled = false; scene.add(dust);

    W.glyphs = (list) => list.forEach((s, i) => {
      const g = glyph[i], ctx = g.c.getContext('2d');
      ctx.clearRect(0, 0, 1024, 512);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; halo(ctx, 34);
      let fs = 360; ctx.font = `800 ${fs}px Unbounded, sans-serif`;
      fs *= Math.min(1, 900 / ctx.measureText(s).width); ctx.font = `800 ${fs}px Unbounded, sans-serif`;
      ctx.fillText(s, 512, 270);
      g.t.needsUpdate = true;
    });
    const m4 = new THREE.Matrix4();
    W.update = (u) => {
      const C = u.chunk, t = u.time;
      chunks.forEach((m, i) => { m.visible = C && C.ax && C.gi === i; });
      if (C && C.ax) {
        const m = chunks[C.gi], a = C.ax;
        m4.set(a[0][0], a[1][0], a[2][0], C.c[0], a[0][1], a[1][1], a[2][1], C.c[1], a[0][2], a[1][2], a[2][2], C.c[2], 0, 0, 0, 1);
        m.matrixAutoUpdate = false; m.matrix.copy(m4); m.matrixWorldNeedsUpdate = true;
      }
      deco.forEach((m) => {
        const d = m.userData, y = ((t * d.sp + d.ph) % 1) * 16 - 8;
        m.position.set(d.x, y, d.z); m.rotation.set(t * 0.1 + d.ph, t * 0.13 + d.ph * 2, d.ph);
      });
    };
    return W;
  }

  // =====================================================================
  // world 2: glacier water. y = 0 is the waterline; the ice boards hold the numbers
  // =====================================================================
  function buildWater(geo) {
    const scene = new THREE.Scene();
    const W = { scene, fog: { a: 0xb8d7e8, u: 0x0d5566, densA: 0.004, densU: 0.045, heightK: 0, water: 1 } };
    // under water the far backdrop must be exactly the fog colour, or a seam shows where the two meet
    scene.add(backdrop(`uniform vec3 uFogU; void main(){
      float y = vD.y;
      vec3 c;
      if (cameraPosition.y < 0.0) c = (mix(uFogU, uFogU * 0.18, smoothstep(0.0, -0.8, y)) + uFogU * 0.6 * smoothstep(0.1, 0.9, y)) * exp(-max(-cameraPosition.y, 0.0) * 0.028);   // same depth darkening as the fog
      else if (y > 0.0) c = mix(vec3(0.72, 0.86, 0.95), vec3(0.32, 0.66, 0.93), smoothstep(0.0, 0.6, y));
      else c = mix(uFogU, uFogU * 0.18, smoothstep(0.0, -0.75, y));
      gl_FragColor = vec4(c, 1.0);
    }`, { uFogU: FOG.uFogU }));
    scene.environment = envFrom([
      backdrop('void main(){ float y = vD.y; vec3 c = y > 0.0 ? mix(vec3(0.75,0.88,0.96), vec3(0.4,0.7,0.95), y) : mix(vec3(0.05,0.33,0.4), vec3(0.01,0.06,0.1), -y); gl_FragColor = vec4(c, 1.0); }'),
      glowPanel(80, 80, [0, 60, 0], [0, 0, 0], 2.2), glowPanel(20, 6, [40, 10, 30], [0, 0, 0], 3)
    ]);
    scene.add(new THREE.HemisphereLight(0xcfeaf5, 0x0d3440, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4); sun.position.set(6, 20, 8); scene.add(sun);

    // the water surface: reflective from above, a bright rippling ceiling from below
    const surf = new THREE.Mesh(new THREE.PlaneGeometry(900, 900, 1, 1), new THREE.ShaderMaterial({
      side: THREE.DoubleSide, uniforms: { uTime: FOG.uTime, uFogU: FOG.uFogU },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'varying vec3 vW; uniform float uTime; uniform vec3 uFogU;\n' + GNOISE + `
      void main(){
        vec2 p = vW.xz;
        float e = 0.15;
        float h0 = fbm2g(p * 0.35 + uTime * vec2(0.05, 0.03)), hx = fbm2g((p + vec2(e, 0.0)) * 0.35 + uTime * vec2(0.05, 0.03)), hz = fbm2g((p + vec2(0.0, e)) * 0.35 + uTime * vec2(0.05, 0.03));
        vec3 n = normalize(vec3((h0 - hx) * 1.6, 1.0, (h0 - hz) * 1.6));
        vec3 v = normalize(cameraPosition - vW);
        float d = length(cameraPosition - vW);
        vec3 c;
        if (cameraPosition.y >= 0.0){
          float fr = pow(1.0 - max(dot(n, v), 0.0), 4.0);
          c = mix(vec3(0.03, 0.22, 0.28), vec3(0.75, 0.87, 0.95), 0.25 + 0.75 * fr);
          c = mix(c, vec3(0.72, 0.85, 0.94), 1.0 - exp(-0.004 * d));
        } else {
          float win = smoothstep(0.55, 0.85, abs(v.y));                       // Snell's window straight up
          float rip = 0.5 + 0.5 * sin(dot(n.xz, vec2(9.0, 7.0)) * 3.0 + h0 * 14.0);
          c = mix(vec3(0.08, 0.42, 0.5), vec3(0.75, 0.95, 1.0), win) * (0.75 + 0.5 * rip);
          c = mix(uFogU * exp(-max(-cameraPosition.y, 0.0) * 0.028), c, exp(-0.035 * d) * (1.0 - smoothstep(18.0, 60.0, d) * (1.0 - smoothstep(0.08, 0.35, abs(v.y)))));   // bright ceiling near, no hard horizon far   // grazing and far: lost in the murk, no hard horizon
        }
        gl_FragColor = vec4(c, 1.0);
      }`
    }));
    surf.rotation.x = -Math.PI / 2; scene.add(surf);

    // icebergs: snow above the line, translucent cyan ice below
    const aboveMat = patch(new THREE.MeshStandardMaterial({ color: 0xf2f6f9, roughness: 0.85 }), { bump: [1.5, 0.5] });
    const belowMat = patch(new THREE.MeshStandardMaterial({ color: 0x9ed3e2, roughness: 0.4, emissive: 0x0b3846, emissiveIntensity: 0.9 }), { bump: [0.9, 0.35], rim: [0.15, 0.45, 0.5], caustic: true });
    [[-9, -24, 1.35, 0.4], [44, -30, 1.1, 2.3], [20, -46, 1.6, 4.0]].forEach(([x, z, s, r]) => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(geo.berg_above, aboveMat), new THREE.Mesh(geo.berg_below, belowMat));
      g.position.set(x, 0, z); g.scale.setScalar(s); g.rotation.y = r; scene.add(g);
    });
    // god rays from the surface
    const rays = new THREE.Group(); scene.add(rays);
    const rayMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: FOG.uTime },
      vertexShader: `attribute float aS; varying vec2 vU; varying float vS; varying float vD; void main(){
        vU = uv; vS = aS;
        vec3 c = (modelMatrix * vec4(0.0, position.y, 0.0, 1.0)).xyz;   // cylindrical billboard
        vec3 toC = cameraPosition - c; toC.y = 0.0; vec3 side = normalize(vec3(-toC.z, 0.0, toC.x));
        vec3 w = c + side * position.x;
        vD = length(w - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
      fragmentShader: 'varying vec2 vU; varying float vS; varying float vD; uniform float uTime;\n' + GNOISE + `void main(){
        float edge = smoothstep(0.0, 0.5, vU.x) * smoothstep(1.0, 0.5, vU.x);
        float fall = pow(vU.y, 2.2) * smoothstep(1.0, 0.9, vU.y) * (1.0 - smoothstep(14.0, 34.0, vD));   // no hard tops, far rays melt into the murk
        float flick = 0.55 + 0.45 * n2(vec2(vS * 13.0, uTime * 0.35));
        gl_FragColor = vec4(vec3(0.55, 0.85, 0.9) * edge * fall * flick * 0.16, 1.0);
      }`
    });
    for (let i = 0; i < 22; i++) {
      const w = 0.6 + Math.random() * 2.2, h = 26 + Math.random() * 10;
      const g = new THREE.PlaneGeometry(w, h); g.translate(0, -h / 2, 0);
      g.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(4).fill(Math.random()), 1));
      const m = new THREE.Mesh(g, rayMat); m.position.set(Math.random() * 60 - 14, 0, -Math.random() * 18 + 2);
      m.rotation.z = (Math.random() - 0.5) * 0.25; m.frustumCulled = false; rays.add(m);
    }
    // marine snow drifting around the camera
    const MN = 2600, mp = new Float32Array(MN * 3);
    for (let i = 0; i < MN * 3; i++) mp[i] = Math.random() * 30;
    const mg = new THREE.BufferGeometry(); mg.setAttribute('position', new THREE.BufferAttribute(mp, 3));
    const msnow = new THREE.Points(mg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { uTime: FOG.uTime, uPx: { value: 900 } },
      vertexShader: `uniform float uTime; uniform float uPx; varying float vA; void main(){
        vec3 p = position + vec3(uTime * 0.12, uTime * 0.06, 0.0);
        p = cameraPosition + mod(p - cameraPosition + 15.0, 30.0) - 15.0;
        vA = step(p.y, -0.1);
        vec4 mv = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = 0.03 * uPx * projectionMatrix[1][1] * 0.5 / -mv.z; vA *= 0.6 * smoothstep(0.5, 2.0, -mv.z) * (1.0 - smoothstep(9.0, 15.0, -mv.z));
      }`,
      fragmentShader: 'varying float vA; void main(){ float r = length(gl_PointCoord - 0.5); if (r > 0.5) discard; gl_FragColor = vec4(vec3(0.8, 0.95, 1.0), vA * smoothstep(0.5, 0.0, r)); }'
    }));
    msnow.frustumCulled = false; scene.add(msnow);

    // boards: placed by main.js, each a block of ice with text frozen just behind its front face
    const boards = {};
    const boardMat = () => iceMaterial({ color: 0xd0e7ed, attenuationColor: new THREE.Color(0x3f95a8), attenuationDistance: 1.3, roughness: 0.14, thickness: 0.7, dispersion: 0.3 }, [9, 0.06]);
    W.setBoards = (specs) => specs.forEach((s, i) => {
      const g = geo[s.mesh], bb = g.boundingBox, size = bb.getSize(new THREE.Vector3());
      const grp = new THREE.Group();
      const m = new THREE.Mesh(g, boardMat()); grp.add(m);
      const sc = s.scale || [1, 1, 1]; m.scale.set(...sc);
      const area = s.area || [0.74, 0.66], fw = size.x * sc[0] * area[0], fh = size.y * sc[1] * area[1];
      const ppu = 520, cw = Math.round(fw * ppu), ch = Math.round(fh * ppu);
      const c = textCanvas(cw, ch), cx2 = c.getContext('2d'); halo(cx2, Math.round(ch * 0.05)); s.draw(cx2, cw, ch);
      const tx = frozenText(textTex(c), fw, fh, false);
      tx.position.z = bb.max.z * sc[2] + 0.015; grp.add(tx);
      grp.position.set(...s.pos); grp.rotation.y = s.rotY || 0;
      grp.userData = { p: new THREE.Vector3(...s.pos), ph: i * 1.7, tx, glow: 0 };
      scene.add(grp); boards[s.id] = grp;
    });
    W.update = (u) => {
      const t = u.time;
      Object.keys(boards).forEach((k) => {
        const b = boards[k], d = b.userData;
        b.visible = innerWidth >= 1000 || k.startsWith('rung');   // narrow windows read the HTML tables instead
        b.position.y = d.p.y + 0.06 * Math.sin(t * 0.6 + d.ph);
        b.rotation.z = 0.02 * Math.sin(t * 0.4 + d.ph); b.rotation.x = 0.03 * Math.sin(t * 0.33 + d.ph * 2);
        const on = !u.focus || u.focus === k || (u.focus.endsWith('*') && k.startsWith(u.focus.slice(0, -1))) ? 1 : 0.35;
        d.glow += (on - d.glow) * 0.08;
        d.tx.userData.b.material.opacity = 0.25 + 0.75 * d.glow;
      });
    };
    return W;
  }

  // =====================================================================
  // world 3: the pedestal and the particle penguin
  // =====================================================================
  function buildStage() {
    const scene = new THREE.Scene();
    const W = { scene, fog: { a: 0xc4c8ce, densA: 0.035, heightK: 0, water: 0 } };
    scene.add(backdrop(`void main(){
      float y = vD.y;
      vec3 c = mix(vec3(0.74, 0.76, 0.79), vec3(0.86, 0.87, 0.89), smoothstep(-0.1, 0.5, y));
      c += 0.12 * smoothstep(0.82, 0.98, y);
      gl_FragColor = vec4(c, 1.0);
    }`));
    scene.environment = envFrom([
      backdrop('void main(){ gl_FragColor = vec4(mix(vec3(0.45,0.47,0.5), vec3(0.92,0.93,0.95), smoothstep(-0.4, 0.6, vD.y)), 1.0); }'),
      glowPanel(40, 3, [0, 30, -10], [0, 0, 0], 6), glowPanel(40, 3, [0, 30, 10], [0, 0, 0], 6), glowPanel(14, 30, [-40, 8, 0], [0, 0, 0], 1.5)
    ]);
    scene.add(new THREE.HemisphereLight(0xf2f4f6, 0x6a7078, 1.3));
    const top = new THREE.DirectionalLight(0xffffff, 1.6); top.position.set(1, 8, 4); scene.add(top);

    const stone = patch(new THREE.MeshPhysicalMaterial({ color: 0xb4b9bf, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.25, envMapIntensity: 1.1 }), { bump: [1.4, 0.06] });
    const prof = [[0, -0.6], [4.6, -0.6], [4.6, -0.02], [4.4, 0.02], [3.9, 0.02], [3.86, 0.0], [3.82, 0.02], [3.34, 0.02], [3.3, 0.0], [3.26, 0.02], [2.4, 0.02],
      [2.32, 0.1], [1.25, 0.1], [1.17, 0.2], [0, 0.2]].map(([x, y]) => new THREE.Vector2(x, y));
    const ped = new THREE.Mesh(new THREE.LatheGeometry(prof, 160), stone); scene.add(ped);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(80, 64), patch(new THREE.MeshStandardMaterial({ color: 0xa9aeb5, roughness: 0.55 }), {}));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.6; scene.add(floor);
    const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.35, 2.6) });
    [[4.42, 0.02], [3.85, 0.012], [3.3, 0.012], [2.34, 0.1], [1.19, 0.2], [6.2, -0.59], [8.5, -0.59]].forEach(([r, y], i) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(r, i > 4 ? 0.02 : 0.011, 6, 200), ringMat);
      m.rotation.x = Math.PI / 2; m.position.y = y + 0.004; scene.add(m);
    });
    // faint triangulated panels at the sides of the room
    const tri = new THREE.WireframeGeometry(new THREE.PlaneGeometry(9, 7, 7, 5));
    const lines = patch(new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22 }), {});
    [[-7.5, 2.2, -3, 0.7], [7.5, 2.2, -3, -0.7], [0, 3.2, -9, 0]].forEach(([x, y, z, r]) => { const l = new THREE.LineSegments(tri, lines); l.position.set(x, y, z); l.rotation.y = r; scene.add(l); });
    // soft shadow under the hovering penguin
    const sc = textCanvas(128, 128), sx = sc.getContext('2d'), gr = sx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(0,0,0,0.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); sx.fillStyle = gr; sx.fillRect(0, 0, 128, 128);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.205; scene.add(shadow);

    const P = penguinPoints(30000);
    const n = P.length / 8, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), seed = new Float32Array(n), lum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos.set(P.subarray(i * 8, i * 8 + 3), i * 3); nor.set(P.subarray(i * 8 + 3, i * 8 + 6), i * 3); seed[i] = P[i * 8 + 6]; lum[i] = P[i * 8 + 7];
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    pg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1)); pg.setAttribute('aLum', new THREE.BufferAttribute(lum, 1));
    const U = {
      uTime: FOG.uTime, uPx: { value: 900 }, uPen: { value: new THREE.Vector3() }, uSpin: { value: 0 }, uAsm: { value: 1 }, uBlur: { value: 0 },
      uRayO: { value: new THREE.Vector3() }, uRayD: { value: new THREE.Vector3(0, 0, -1) }, uHitK: { value: 0 }
    };
    const pts = new THREE.Points(pg, new THREE.ShaderMaterial({
      uniforms: Object.assign({}, FOG, U),
      vertexShader: `attribute float aSeed; attribute float aLum;
uniform float uTime; uniform float uPx; uniform vec3 uPen; uniform float uSpin; uniform float uAsm; uniform float uBlur;
uniform vec3 uRayO; uniform vec3 uRayD; uniform float uHitK;
varying vec3 vC; varying float vSeed; varying vec3 vWPos;
void main(){
  float sd = aSeed; vec3 lp = position, nn = normal;
  float hy = smoothstep(0.72, 0.86, lp.y) * (0.4 * sin(uTime * 0.31) + 0.14 * sin(uTime * 0.83));   // looks around
  mat2 rh = mat2(cos(hy), sin(hy), -sin(hy), cos(hy)); lp.xz = rh * lp.xz; nn.xz = rh * nn.xz;
  lp.xz *= 1.0 + 0.014 * sin(uTime * 1.4) * (1.0 - smoothstep(0.6, 0.85, lp.y));                   // breathing
  mat2 ry = mat2(cos(uSpin), sin(uSpin), -sin(uSpin), cos(uSpin)); lp.xz = ry * lp.xz; nn.xz = ry * nn.xz;
  float loose = step(0.975, fract(sd * 53.7)), dr = fract(uTime * 0.09 + sd * 17.0);
  lp += loose * (nn * 0.28 * dr + vec3(0.0, 0.25 * dr, 0.0));
  vec3 r3 = vec3(fract(sd * 91.7) - 0.5, fract(sd * 47.3), fract(sd * 13.9) - 0.5);
  float sc = (1.0 - uAsm) * 2.5 + uBlur * 0.9;
  lp += (nn * 0.5 + r3 * 1.6 + vec3(0.0, 0.4 * sin(uTime * 0.7 + sd * 9.0), 0.0)) * sc * (0.25 + sd);
  vec3 p = uPen + lp;
  // the pointer catches the beads near it and a vortex carries them up, fast and far; they fly home when it leaves
  vec3 rel = p - uRayO; vec3 perp = rel - uRayD * dot(rel, uRayD); float d = length(perp);
  float f = uHitK * smoothstep(0.5, 0.12, d) * step(fract(sd * 3.3), 0.82);
  float u = fract(sd * 13.7 + uTime * 0.62);                       // each caught bead loops bottom to top every ~1.6 s
  vec3 o = p - uPen; float a0 = atan(o.z, o.x), r0 = length(o.xz);
  float ang = a0 + u * 7.5 + uTime * 1.8;                         // turns as it climbs
  float rad = mix(r0, 0.45 + 0.75 * u + 0.12 * sin(sd * 40.0 + uTime * 3.0), smoothstep(0.0, 0.25, u));
  vec3 vx = uPen + vec3(cos(ang) * rad, o.y + u * u * 3.4 + 0.08 * sin(sd * 70.0), sin(ang) * rad);
  p = mix(p, vx, f);
  float tail = 1.0 - f * smoothstep(0.75, 1.0, u);                 // shrink out at the top, so the loop back is never seen
  vWPos = p;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = max(1.0, (0.019 + 0.012 * fract(sd * 7.1)) * (1.0 + uBlur + f * 0.5) * tail * uPx * projectionMatrix[1][1] * 0.5 / -mv.z);
  vec3 v = normalize(cameraPosition - p);
  vec3 L = normalize(vec3(0.25, 0.9, 0.45));
  float lam = 0.38 + 0.62 * max(dot(nn, L), 0.0), sky = 0.5 + 0.5 * nn.y;
  float spec = pow(max(dot(nn, normalize(L + v)), 0.0), 28.0) * 0.3;
  float rim = pow(1.0 - max(dot(nn, v), 0.0), 3.0);
  vec3 base = vec3(mix(0.13, 0.96, aLum)) * vec3(0.95, 0.98, 1.03);
  vC = mix(base * (lam * 0.78 + sky * 0.32) + spec + rim * vec3(0.28, 0.31, 0.36), vec3(1.35, 1.42, 1.5), f * 0.85);   // caught beads go bright white, like blown snow
  vSeed = sd;
}`,
      fragmentShader: `uniform float uAsm;\nvarying vec3 vC; varying float vSeed; varying vec3 vWPos;\n${GNOISE}${GFOG}
void main(){
  vec2 c = gl_PointCoord - 0.5; float r = length(c);
  if (r > 0.5 || fract(vSeed * 31.3) > uAsm * 1.25) discard;
  float bead = 0.55 + 0.45 * sqrt(max(0.0, 1.0 - 4.0 * r * r));
  gl_FragColor = vec4(applyFog(vC * bead, vWPos), 1.0);
}`
    }));
    pts.frustumCulled = false; scene.add(pts);

    const ray = new THREE.Raycaster(), center = new THREE.Vector3(), cl = new THREE.Vector3();
    let hitK = 0;
    W.update = (u, dt) => {
      U.uPen.value.set(...u.pen); U.uSpin.value = u.spin; U.uAsm.value = u.assemble; U.uBlur.value = u.blur;
      shadow.material.opacity = 0.9 - (u.pen[1] - 0.62) * 3;
      let want = 0;
      if (u.hover) {
        ray.setFromCamera(new THREE.Vector2(u.ptr[0], u.ptr[1]), camera);
        center.set(u.pen[0], u.pen[1] + 0.6, u.pen[2]);
        ray.ray.closestPointToPoint(center, cl);
        const dx = Math.hypot(cl.x - center.x, cl.z - center.z), dy = Math.abs(cl.y - center.y);
        if (dx < 0.6 && dy < 0.75) want = 1;
        // the swirl follows the pointer with a little lag
        U.uRayO.value.lerp(ray.ray.origin, 0.25); U.uRayD.value.lerp(ray.ray.direction, 0.25).normalize();
      }
      hitK += (want - hitK) * (want > hitK ? 6 : 1.4) * dt;
      U.uHitK.value = hitK;
    };
    return W;
  }

  // ---------- the round penguin: a smooth union of simple shapes, sampled evenly on its surface ----------
  // returns 8 floats a point: position, normal, seed, brightness
  function penguinPoints(N) {
    const smin = (a, b, k) => { const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1); return b + (a - b) * h - k * h * (1 - h); };
    const ell = (p, c, r) => { const x = (p[0] - c[0]) / r[0], y = (p[1] - c[1]) / r[1], z = (p[2] - c[2]) / r[2], k0 = Math.hypot(x, y, z), k1 = Math.hypot(x / r[0], y / r[1], z / r[2]); return k0 * (k0 - 1) / Math.max(k1, 1e-6); };
    function flipper(p, s) { // a flat blade hanging down and out from the shoulder
      const a = s * 0.32, q = [p[0] - s * 0.4, p[1] - 0.5, p[2] + 0.02], c = Math.cos(a), si = Math.sin(a);
      return ell([q[0] * c - q[1] * si, q[0] * si + q[1] * c, q[2]], [0, 0, 0], [0.055, 0.27, 0.13]);
    }
    function beak(p) { // short, soft cone pointing forward
      const t = clamp((p[2] - 0.33) / 0.12, 0, 1), r = 0.065 * (1 - t) + 0.012, cy = 0.905 - 0.03 * t;
      return Math.hypot(p[0], (p[1] - cy) * 1.15, Math.max(0, p[2] - 0.45) + Math.max(0, 0.33 - p[2])) - r;
    }
    function sdf(p) {
      const yb = p[1] - 0.47, w = 1 + 0.12 * clamp(-yb / 0.5, -1, 1);                   // bottom-heavy body
      let d = ell([p[0] / w, p[1], p[2] / w], [0, 0.47, 0], [0.43, 0.48, 0.39]);
      d = smin(d, ell(p, [0, 0.96, 0.03], [0.33, 0.31, 0.31]), 0.16);                     // big round head, no neck
      d = smin(d, Math.min(flipper(p, 1), flipper(p, -1)), 0.035);
      d = smin(d, beak(p), 0.03);
      d = Math.min(d, ell(p, [0.15, 0.03, 0.2], [0.11, 0.035, 0.13]), ell(p, [-0.15, 0.03, 0.2], [0.11, 0.035, 0.13]));   // feet
      return d;
    }
    const grad = (p) => { const e = 0.002, g = [0, 0, 0]; for (let j = 0; j < 3; j++) { const a = p.slice(), b = p.slice(); a[j] += e; b[j] -= e; g[j] = sdf(a) - sdf(b); } const l = Math.hypot(...g) || 1; return g.map((x) => x / l); };
    // brightness: dark back and cap, white belly and face mask, mid-grey beak and feet, dark eyes
    function lumAt(p, nrm) {
      const x = p[0], y = p[1], z = p[2];
      if (y < 0.075 && z > 0.05) return 0.55;                                            // feet
      if (beak(p) < 0.012) return 0.6;                                                    // beak
      if (Math.abs(x) > 0.38 && y > 0.22 && y < 0.78) return nrm[0] * Math.sign(x) > 0.2 ? 0.08 : 0.35;   // flippers
      const eye = Math.min(Math.hypot(x - 0.12, y - 1.0, (z - 0.29) * 0.6), Math.hypot(x + 0.12, y - 1.0, (z - 0.29) * 0.6));
      if (eye < 0.045 && z > 0.18) return eye < 0.014 ? 0.9 : 0.02;                       // eyes with a glint
      if (y > 0.8) {                                                                      // head: two white lobes, dark cap and a dark stripe to the beak
        const lobe = Math.min(Math.hypot((x - 0.13) / 0.15, (y - 0.97) / 0.17), Math.hypot((x + 0.13) / 0.15, (y - 0.97) / 0.17));
        const face = z > 0.06 && (lobe < 1 || (y < 0.9 && Math.abs(x) < 0.26)) && !(Math.abs(x) < 0.045 && y > 0.93);
        return face ? 0.95 : 0.1;
      }
      const belly = z > 0.0 && Math.hypot(x / 0.34, (y - 0.43) / 0.46) < 1;
      return belly ? 0.93 : 0.1;
    }
    const out = new Float32Array(N * 8);
    let made = 0, guard = 0;
    while (made < N && guard++ < N * 80) {
      const p = [Math.random() * 1.2 - 0.6, Math.random() * 1.35, Math.random() * 1.1 - 0.52];
      if (Math.abs(sdf(p)) > 0.012) continue;                                             // a thin shell: even density on the surface
      for (let k = 0; k < 3; k++) { const d = sdf(p), g = grad(p); p[0] -= d * g[0]; p[1] -= d * g[1]; p[2] -= d * g[2]; }
      const n = grad(p), l = lumAt(p, n) * (0.9 + 0.2 * Math.random());
      out.set([p[0], p[1], p[2], n[0], n[1], n[2], Math.random(), l], made * 8); made++;
    }
    return out.subarray(0, made * 8);
  }

  // =====================================================================
  // post: bloom + the scroll blur/smear, tone mapping and grain
  // =====================================================================
  const rtMain = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: true, samples: LOW ? 2 : 4 });
  const LV = 5, rtB = Array.from({ length: LV }, () => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }));
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quadScene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quad.frustumCulled = false; quadScene.add(quad);
  const QV = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const down = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uPre: { value: 0 } }, vertexShader: QV, depthTest: false, depthWrite: false,
    fragmentShader: `varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uPre;
      // a single NaN pixel would grow into a black block through the mip chain: drop it here
      vec3 T(vec2 uv){ vec3 c = texture2D(tSrc, uv).rgb; return c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0 ? min(c, vec3(64.0)) : vec3(0.0); }
      void main(){ vec2 o = uTexel;
        vec3 c = T(vUv) * 0.5 + (T(vUv + vec2(-o.x, -o.y)) + T(vUv + vec2(o.x, -o.y)) + T(vUv + vec2(-o.x, o.y)) + T(vUv + o)) * 0.125;
        if (uPre > 0.5){ float l = max(c.r, max(c.g, c.b)); c *= smoothstep(1.5, 2.8, l) / max(l, 1e-3) * min(l, 6.0); }
        gl_FragColor = vec4(c, 1.0); }`
  });
  const up = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, vertexShader: QV, depthTest: false, depthWrite: false,
    blending: THREE.AdditiveBlending, transparent: true,
    fragmentShader: `varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
      void main(){ vec2 o = uTexel; vec3 c = vec3(0.0);
        c += texture2D(tSrc, vUv + vec2(-o.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(o.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, -o.y)).rgb + texture2D(tSrc, vUv + vec2(0.0, o.y)).rgb;
        c = c * 0.25; gl_FragColor = vec4(c * 0.7, 1.0); }`
  });
  const comp = new THREE.ShaderMaterial({
    uniforms: { tA: { value: rtMain.texture }, tB: { value: rtB[0].texture }, uBlur: { value: 0 }, uTime: { value: 0 }, uBloom: { value: 0.55 }, uRes: { value: new THREE.Vector2() } },
    vertexShader: QV, depthTest: false, depthWrite: false,
    fragmentShader: `varying vec2 vUv; uniform sampler2D tA; uniform sampler2D tB; uniform float uBlur; uniform float uTime; uniform float uBloom; uniform vec2 uRes;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 S(vec2 uv){ return texture2D(tA, uv).rgb + texture2D(tB, uv).rgb * uBloom; }
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main(){
  vec2 uv = vUv; float k = uBlur; vec3 col;
  if (k < 0.004) col = S(uv);
  else {
    float band = floor(uv.y * 54.0), tick = floor(uTime * 12.0);
    if (hash(vec2(band, tick)) > 1.0 - k * 0.18){ float px = 0.006 + 0.02 * hash(vec2(band, 3.0)); uv.x = floor(uv.x / px) * px + (hash(vec2(band, tick + 7.0)) - 0.5) * 0.05 * k; }
    vec2 dir = uv - 0.5; col = vec3(0.0);
    for (int i = 0; i < 12; i++){
      float f = float(i) / 11.0, s = 1.0 - k * 0.12 * f, an = f * 6.2832 * 1.618;
      vec2 j = vec2(cos(an), sin(an)) * k * 0.028 * f;
      col.r += S(0.5 + dir * (s - k * 0.024) + j).r; col.g += S(0.5 + dir * s + j).g; col.b += S(0.5 + dir * (s + k * 0.024) + j).b;
    }
    col /= 12.0;
    col = mix(col, vec3(0.62, 0.66, 0.7), k * 0.25);
  }
  col = aces(col * 0.82);
  vec2 q = vUv - 0.5; col *= 1.0 - 0.32 * dot(q, q) * 1.6;               // vignette
  col = pow(col, vec3(1.0 / 2.2));
  col += (hash(vUv * uRes + fract(uTime) * 91.0) - 0.5) * (0.025 + 0.05 * k); // grain
  gl_FragColor = vec4(col, 1.0);
}`
  });
  function pass(mat, target) { quad.material = mat; renderer.setRenderTarget(target); renderer.render(quadScene, quadCam); }

  let q = LOW ? 0.7 : 1, W0 = 0, H0 = 0, last = performance.now();
  const base = () => Math.min(window.devicePixelRatio || 1, 1.5);
  function size() {
    const w = innerWidth, h = innerHeight, pr = clamp(base() * q, 0.6, 2);
    renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
    W0 = Math.round(w * pr); H0 = Math.round(h * pr);
    rtMain.setSize(W0, H0);
    rtB.forEach((r, i) => r.setSize(Math.max(1, W0 >> (i + 1)), Math.max(1, H0 >> (i + 1))));
    comp.uniforms.uRes.value.set(W0, H0);
  }
  const api = {
    size, quality(f) { const nq = clamp(q * f, 0.5, 1); if (Math.abs(nq - q) > 0.04) { q = nq; size(); } },
    glyphs(list) { worlds[1].glyphs(list); },
    setBoards(specs) { worlds[2].setBoards(specs); },
    anchors() { return worlds[0].anchorPos; },
    render(u) {
      const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000); last = now;
      const W = worlds[u.world];
      FOG.uTime.value = u.time;
      const fg = W.fog;
      FOG.uFogA.value.set(fg.a); if (fg.u) FOG.uFogU.value.set(fg.u);
      FOG.uDensA.value = fg.densA * (u.fogMul || 1); FOG.uDensU.value = (fg.densU || 0.05) * (u.murk || 1);
      FOG.uWater.value = fg.water; FOG.uHeightK.value = fg.heightK;
      PATCH.uCaust.value = u.world === 2 ? 0.9 : 0;
      camera.position.set(...u.ro); camera.up.set(0, 1, 0); camera.lookAt(...u.ta);
      camera.fov = 2 * Math.atan(0.5 / u.focal) * 180 / Math.PI; camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
      camera.projectionMatrix.elements[8] = -u.shift[0] * 2 * innerHeight / innerWidth;
      camera.projectionMatrix.elements[9] = -u.shift[1] * 2;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      if (W.pxH !== H0) { W.pxH = H0; W.scene.traverse((o) => { if (o.material && o.material.uniforms && o.material.uniforms.uPx) o.material.uniforms.uPx.value = H0; }); }
      W.update(u, dt);
      renderer.setRenderTarget(rtMain); renderer.clear(); renderer.render(W.scene, camera);
      // bloom: bright parts down a mip chain, then back up
      let src = rtMain;
      for (let i = 0; i < LV; i++) { down.uniforms.tSrc.value = src.texture; down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height); down.uniforms.uPre.value = i === 0 ? 1 : 0; pass(down, rtB[i]); src = rtB[i]; }
      for (let i = LV - 1; i > 0; i--) { up.uniforms.tSrc.value = rtB[i].texture; up.uniforms.uTexel.value.set(1 / rtB[i].width, 1 / rtB[i].height); renderer.autoClear = false; pass(up, rtB[i - 1]); renderer.autoClear = true; }
      comp.uniforms.uBlur.value = u.blur; comp.uniforms.uTime.value = u.time;
      comp.uniforms.uBloom.value = u.world === 0 ? 0.6 : u.world === 3 ? 0.5 : 0.35;
      pass(comp, null);
    }
  };
  size();
}

window.createScene = createScene;
window.dispatchEvent(new Event('scene-module'));
