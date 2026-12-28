import {
  ACESFilmicToneMapping,
  BoxGeometry,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  Path,
  PerspectiveCamera,
  Scene,
  Shape,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

/**
 * The dil0 emblem: a slashed zero cut from machined plates, stacked like a heat sink.
 * While a beat plays, each plate rides on its own frequency band and the stack opens up;
 * the core plate lights up in the store's accent colour.
 */
const PLATES = 15;
const CORE = (PLATES - 1) / 2;
export const BANDS = CORE + 1;

function zeroShape(outerX: number, outerY: number, wall: number): Shape {
  const superellipse = (path: Path, rx: number, ry: number, reverse: boolean) => {
    const n = 3.1;
    const steps = 72;
    for (let i = 0; i <= steps; i++) {
      const t = ((reverse ? -i : i) / steps) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      const x = Math.sign(c) * Math.abs(c) ** (2 / n) * rx;
      const y = Math.sign(s) * Math.abs(s) ** (2 / n) * ry;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
  };
  const shape = new Shape();
  superellipse(shape, outerX, outerY, false);
  // The slash leaves two openings. Each is half of the inner superellipse, cut along the diagonal.
  const n = 3.1;
  const rx = outerX - wall;
  const ry = outerY - wall;
  const dir = new Vector2(0.62, 1).normalize();
  const normal = new Vector2(-dir.y, dir.x);
  const gap = 0.17;
  for (const side of [1, -1]) {
    const points: Vector2[] = [];
    for (let i = 0; i <= 220; i++) {
      const t = (i / 220) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      const p = new Vector2(Math.sign(c) * Math.abs(c) ** (2 / n) * rx, Math.sign(s) * Math.abs(s) ** (2 / n) * ry);
      if (p.dot(normal) * side > gap) points.push(p);
    }
    // Start the outline at the cut so the straight edge closes the shape.
    let start = 0;
    let longest = 0;
    for (let i = 0; i < points.length; i++) {
      const d = points[i].distanceTo(points[(i + 1) % points.length]);
      if (d > longest) {
        longest = d;
        start = i + 1;
      }
    }
    const ordered = [...points.slice(start), ...points.slice(0, start)];
    const hole = new Path();
    ordered.forEach((p, i) => (i ? hole.lineTo(p.x, p.y) : hole.moveTo(p.x, p.y)));
    hole.closePath();
    shape.holes.push(hole);
  }
  return shape;
}

/** Soft boxes in a dark room. Everything the metal reflects comes from here. */
function studio(accent: Color, second: Color): Scene {
  const scene = new Scene();
  const panel = (color: Color, strength: number, size: [number, number], at: [number, number, number]) => {
    const mesh = new Mesh(new BoxGeometry(size[0], size[1], 0.05), new MeshBasicMaterial({ color: color.clone().multiplyScalar(strength) }));
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  const white = new Color('#ffffff');
  scene.background = new Color('#050505');
  panel(white, 11, [5, 1.6], [-3.2, 5.6, 2.4]);
  panel(white, 5, [0.7, 7], [6, 1, 1.5]);
  panel(white, 3.2, [0.35, 6], [-5.4, 0, 3.6]);
  panel(white, 1.1, [9, 0.5], [0, -5, 4]);
  panel(white, 2.4, [6, 3], [2, 3, -6]);
  // This wall is what the front face mirrors. The gaps between the panels sweep across it as the emblem turns.
  panel(white, 0.42, [2.4, 7], [-6, -1.2, 1.4]);
  panel(white, 6, [0.8, 8], [-6, -1.6, 2.9]);
  panel(white, 2.2, [0.3, 7], [-6, -1.6, 0.2]);
  return scene;
}

export interface EmblemOptions {
  accent: string;
  second: string;
  background: string | null;
  readBands: (out: Float32Array) => void;
  pixelRatio?: number;
  /** Skips the entrance, for still renders. */
  still?: boolean;
}

export interface Emblem {
  setTheme(accent: string, second: string): void;
  resize(width: number, height: number): void;
  point(x: number, y: number): void;
  frame(time: number, delta: number): void;
  dispose(): void;
}

export function createEmblem(canvas: HTMLCanvasElement, options: EmblemOptions): Emblem {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92;
  renderer.setPixelRatio(options.pixelRatio ?? Math.min(window.devicePixelRatio, 1.75));

  const scene = new Scene();
  if (options.background) scene.background = new Color(options.background);
  const camera = new PerspectiveCamera(26, 1, 0.1, 50);
  camera.position.set(0, 0, 9.2);

  const pmrem = new PMREMGenerator(renderer);
  let environment = pmrem.fromScene(studio(new Color(options.accent), new Color(options.second)), 0.015);
  scene.environment = environment.texture;

  const shape = zeroShape(1.06, 1.62, 0.44);
  const plate = new ExtrudeGeometry(shape, { depth: 0.052, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.014, bevelSegments: 2, curveSegments: 4 });
  plate.translate(0, 0, -0.026);
  // A perfectly flat mirror shows one tone. Crowning the faces a little, as polished metal is, lets light run across them.
  const normals = plate.getAttribute('normal');
  const positions = plate.getAttribute('position');
  for (let i = 0; i < normals.count; i++) {
    if (Math.abs(normals.getZ(i)) < 0.95) continue;
    const crown = new Vector3(positions.getX(i) * 0.34, positions.getY(i) * 0.2, normals.getZ(i)).normalize();
    normals.setXYZ(i, crown.x, crown.y, crown.z);
  }
  const metal = new MeshStandardMaterial({ color: '#c4c5c6', metalness: 1, roughness: 0.19, envMapIntensity: 1 });
  const plates = new InstancedMesh(plate, metal, PLATES - 1);
  plates.frustumCulled = false;
  const coreMaterial = new MeshStandardMaterial({ color: '#77787a', metalness: 1, roughness: 0.28, emissive: new Color(options.accent), envMapIntensity: 0.35, emissiveIntensity: 0, toneMapped: false });
  const core = new Mesh(plate, coreMaterial);
  const key = new DirectionalLight('#ffffff', 1.1);
  key.position.set(-3, 5, 6);

  const group = new Group();
  group.add(plates, core);
  scene.add(group, key);

  const bands = new Float32Array(BANDS);
  const eased = new Float32Array(BANDS);
  const matrix = new Matrix4();
  const target = new Vector2();
  const view = new Vector2();
  let glow = 0;
  let intro = options.still ? 1 : 0;
  if (options.still) options.readBands(eased);

  const layout = (time: number) => {
    // The plates arrive from depth once, then only the music moves them.
    const enter = 1 - (1 - Math.min(1, intro)) ** 4;
    const base = 0.104 + (1 - enter) * 0.34;
    for (let i = 0, slot = 0; i < PLATES; i++) {
      const offset = i - CORE;
      const band = eased[Math.abs(offset)];
      const twist = Math.sin(time * 0.35 + offset * 0.32) * 0.012 * offset + offset * band * 0.028;
      const z = offset * base * (1 + eased[0] * 0.55) + Math.sign(offset) * band * 0.12;
      const scale = 1 - Math.abs(offset) * 0.012 + band * 0.07;
      matrix.makeRotationZ(-twist);
      matrix.scale({ x: scale, y: scale, z: 1 } as never);
      matrix.setPosition(0, 0, z);
      if (offset === 0) {
        core.matrixAutoUpdate = false;
        core.matrix.copy(matrix);
      } else plates.setMatrixAt(slot++, matrix);
    }
    plates.instanceMatrix.needsUpdate = true;
  };

  return {
    setTheme(accent, second) {
      const next = pmrem.fromScene(studio(new Color(accent), new Color(second)), 0.015);
      environment.dispose();
      environment = next;
      scene.environment = next.texture;
      coreMaterial.emissive.set(accent);
    },
    resize(width, height) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.position.z = width < height ? 11.5 : 9.2;
      camera.updateProjectionMatrix();
    },
    point(x, y) {
      target.set(x, y);
    },
    frame(time, delta) {
      const dt = Math.min(delta, 0.05);
      intro += dt / 1.5;
      options.readBands(bands);
      let energy = 0;
      for (let i = 0; i < BANDS; i++) {
        // Fast attack, slow release: the metal hits with the drums and settles between them.
        const rate = bands[i] > eased[i] ? 22 : 5;
        eased[i] += (bands[i] - eased[i]) * (1 - Math.exp(-rate * dt));
        energy += bands[i];
      }
      glow += ((energy > 0.02 ? 0.5 + Math.min(0.5, eased[0] * 0.9) : 0) - glow) * (options.still ? 1 : 1 - Math.exp(-6 * dt));
      coreMaterial.emissiveIntensity = glow;
      view.lerp(target, 1 - Math.exp(-3.2 * dt));
      group.rotation.y = -0.62 + view.x * 0.38 + Math.sin(time * 0.22) * 0.07;
      group.rotation.x = 0.2 + view.y * 0.2 + Math.sin(time * 0.17) * 0.03;
      group.rotation.z = -0.05;
      layout(time);
      renderer.render(scene, camera);
    },
    dispose() {
      plate.dispose();
      metal.dispose();
      coreMaterial.dispose();
      plates.dispose();
      environment.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
