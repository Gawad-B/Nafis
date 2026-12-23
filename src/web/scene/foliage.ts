// Trees, shrubs and pot plants: pictures of scanned plants (assets/, tree and plant made by tools/bake-tree.mjs), each
// standing on three crossed cards with one of its three side views on each.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Trash } from './kit';
import type { Photos } from './photo';

/**
 * Three upright cards, `wide` times as wide as they are high, one metre high, foot at the origin. Their
 * normals point away from the heart of the crown, so the light rounds it off like a solid thing.
 */
function crossed(trash: Trash, wide: number, heart = 0.5): THREE.BufferGeometry {
  const cards = [0, 1, 2].map((i) => {
    const card = new THREE.PlaneGeometry(wide, 1, 2, 4).translate(0, 0.5, 0);
    const uv = card.getAttribute('uv');
    for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / 3);
    return card.rotateY((i * Math.PI) / 3);
  });
  const merged = trash.keep(mergeGeometries(cards));
  for (const card of cards) card.dispose();
  const at = merged.getAttribute('position');
  const normal = merged.getAttribute('normal');
  const out = new THREE.Vector3();
  for (let i = 0; i < normal.count; i++) {
    out.set(at.getX(i), (at.getY(i) - heart) * 1.2, at.getZ(i)).normalize();
    // A little upward lean, so the underside of a plant does not turn black.
    out.y += 0.45;
    out.normalize();
    normal.setXYZ(i, out.x, out.y, out.z);
  }
  return merged;
}

export function makeFoliage(trash: Trash, photos: Photos) {
  const leafy = (file: string) => {
    const material = trash.keep(new THREE.MeshLambertMaterial({
      map: photos.cutout(file), alphaTest: 0.22, side: THREE.DoubleSide,
    }));
    // Soft edges from the multisampling, so leaves do not crawl.
    material.alphaToCoverage = true;
    material.color.setScalar(1.05);
    material.onBeforeCompile = (shader) => {
      // The same rounding on the back of a card, or half of every plant would be dark.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\nnormal = normalize(vNormal);',
      );
    };
    material.customProgramCacheKey = () => 'leaves';
    return material;
  };
  // A lumpy ball of dark leaves inside each tree crown, which closes the gaps between the cards.
  const core = trash.keep(new THREE.IcosahedronGeometry(0.5, 2));
  const point = core.getAttribute('position');
  for (let i = 0; i < point.count; i++) {
    const [x, y, z] = [point.getX(i), point.getY(i), point.getZ(i)];
    const bump = 0.78 + 0.34 * Math.abs(Math.sin(x * 17 + y * 11) * Math.cos(z * 13 - y * 7));
    point.setXYZ(i, x * bump, y * bump, z * bump);
  }
  core.computeVertexNormals();
  return {
    core: { geometry: core, material: trash.keep(new THREE.MeshLambertMaterial({ color: '#26331f', flatShading: true })) },
    tree: { geometry: crossed(trash, 0.8, 0.7), material: leafy('tree.webp') },
    bush: { geometry: crossed(trash, 1.33), material: leafy('bush.webp') },
    plant: { geometry: crossed(trash, 0.8), material: leafy('plant.webp') },
  };
}
export type Foliage = ReturnType<typeof makeFoliage>;

/** Tints multiplied over the pictures, from olive to a deeper green. */
export const LEAF_TINTS = ['#ffffff', '#dfe8d2', '#f4ecd0', '#cfdccb', '#eef2e0'];
