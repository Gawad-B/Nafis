// Run once, by bake-tree.mjs: draws the scanned tree (CC0, never shipped: 97 MB) from three sides into
// one picture with a see-through background. The scene stands these on crossed cards.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const WIDTH = 512;
const HEIGHT = 640;
const source = new URLSearchParams(location.search).get('gltf')!;

async function bake() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(WIDTH * 2, HEIGHT * 2);
  renderer.setClearColor(0x000000, 0);
  const gltf = await new GLTFLoader().loadAsync(source);
  const tree = gltf.scene;
  tree.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const old = o.material as THREE.MeshStandardMaterial;
    o.material = new THREE.MeshLambertMaterial({ map: old.map, side: THREE.DoubleSide });
  });
  const scene = new THREE.Scene();
  scene.add(tree, new THREE.HemisphereLight('#ffffff', '#59634a', 2.6));
  const light = new THREE.DirectionalLight('#fff4e4', 1.4);
  light.position.set(-2, 3, 2);
  scene.add(light);
  const box = new THREE.Box3().setFromObject(tree);
  const size = box.getSize(new THREE.Vector3());
  const tall = size.y;
  const wide = Math.max(size.x, size.z);
  const half = Math.max(tall / 2, (wide / 2) * (HEIGHT / WIDTH));
  const camera = new THREE.OrthographicCamera(-half * (WIDTH / HEIGHT), half * (WIDTH / HEIGHT), half, -half, 0.1, 200);
  const atlas = document.createElement('canvas');
  atlas.width = WIDTH * 3;
  atlas.height = HEIGHT;
  const g = atlas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  const middle = box.getCenter(new THREE.Vector3());
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI) / 3;
    camera.position.set(middle.x + Math.sin(a) * 50, box.min.y + half, middle.z + Math.cos(a) * 50);
    camera.lookAt(middle.x, box.min.y + half, middle.z);
    renderer.render(scene, camera);
    g.drawImage(renderer.domElement, i * WIDTH, 0, WIDTH, HEIGHT);
  }
  return atlas.toDataURL('image/png');
}

const page = window as unknown as { __png?: string; __error?: string };
bake().then((png) => (page.__png = png), (e: unknown) => (page.__error = String(e)));
