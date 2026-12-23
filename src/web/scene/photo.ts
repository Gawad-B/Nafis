// The photographed materials (CC0, see assets/CREDITS.md). They are shared by every surface that
// uses them, and the scene waits for them before it draws its first picture.
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { Trash } from './kit';

const url = (file: string) => new URL(`./assets/${file}`, import.meta.url).href;

const SETS = {
  brick: { file: 'factory_brick', tile: [1.6, 1.6], mean: '#876c56' },
  facade: { file: 'rectangular_facade_tiles_02', tile: [2.4, 2.4], mean: '#685a53' },
  asphalt: { file: 'clean_asphalt', tile: [5, 5], mean: '#454746' },
  paving: { file: 'rectangular_paving', tile: [2.4, 2.4], mean: '#7f6c55' },
  grass: { file: 'grass_ground', tile: [6, 6], mean: '#6e603e' },
  laminate: { file: 'laminate_floor_02', tile: [2, 2], mean: '#9c8064' },
  granite: { file: 'granite_tile', tile: [2.4, 2.4], mean: '#4e4e4e' },
  roof: { file: 'grey_roof_01', tile: [4.5, 4.5], mean: '#575651' },
} as const;

export type PhotoName = keyof typeof SETS;

export interface Photo {
  diffuse: THREE.Texture;
  normal: THREE.Texture;
  /** Metres covered by one repeat, so a brick keeps its true size. */
  tile: THREE.Vector2;
  /** The average colour (linear), for surfaces that want only the grain and their own colour. */
  mean: THREE.Color;
}

export function makePhotos(trash: Trash) {
  const manager = new THREE.LoadingManager();
  /** Resolves when everything asked for has arrived, or has failed. */
  const ready = new Promise<void>((done) => {
    manager.onLoad = () => done();
  });
  const loader = new THREE.TextureLoader(manager);
  const load = (file: string, colour: boolean) => {
    const texture = trash.keep(loader.load(url(file)));
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    if (colour) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  const cache = new Map<PhotoName, Photo>();
  const get = (name: PhotoName): Photo => {
    let photo = cache.get(name);
    if (!photo) {
      const set = SETS[name];
      photo = {
        diffuse: load(`${set.file}_diff.jpg`, true),
        normal: load(`${set.file}_nor.jpg`, false),
        tile: new THREE.Vector2(...set.tile),
        mean: new THREE.Color(set.mean),
      };
      cache.set(name, photo);
    }
    return photo;
  };
  const sky = trash.keep(new HDRLoader(manager).load(url('sky.hdr')));
  sky.mapping = THREE.EquirectangularReflectionMapping;
  sky.wrapS = THREE.RepeatWrapping;
  /** A plant picture with a see-through background. */
  const cutout = (file: string) => {
    const texture = load(file, true);
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    return texture;
  };
  return { get, cutout, sky, ready };
}
export type Photos = ReturnType<typeof makePhotos>;
