// The materials. Textures are laid on by position in the shader, so a box stretched to any size keeps
// joints and grain at their true scale. The same small patch darkens the foot of walls and furniture,
// which grounds things for almost no cost.
import * as THREE from 'three';
import { TILE } from './textures';
import type { SurfaceName } from './textures';
import type { Trash } from './kit';
import type { LightMap } from './lightmap';
import type { Photo } from './photo';
import { FLOOR_H } from './geometry';

export interface SurfaceOptions {
  map: THREE.Texture;
  name: SurfaceName;
  /** Matte things use the cheap Lambert model; things with a sheen use Standard. */
  matte?: boolean;
  roughness?: number;
  metalness?: number;
  /** Strength of the relief. */
  bump?: number;
  /** Darkening at the foot: `foot` metres above `from`, repeating every `every` metres. */
  ao?: { strength: number; foot: number; from?: number; every?: number; eave?: number };
  /** Radius in metres of rounded edges, for boxes built with bevelBox(). */
  bevel?: number;
  vertexColors?: boolean;
  /** Share of its own colour a matte surface gives off, so a status colour stays true in shade. */
  lift?: number;
  /** A second, much larger lookup that breaks up the repeat. */
  macro?: boolean;
  /** A photographed colour and normal map, laid on by position in place of the drawn grain. */
  photo?: Photo;
  /** How much of the photograph's own colour to keep, against the surface's colour with its grain. */
  photoColour?: number;
  /** Brightens a dark photograph. */
  gain?: number;
  /** Slow stains and patches, 0 to 1, which also hide the repeat of the photograph. */
  mottle?: number;
  /**
   * Lit by itself and not by the scene's lights, so that indoor things keep their colour at dusk.
   * With a light map the floor's soft shade and warm lamps are applied too.
   */
  indoor?: LightMap | 'plain';
}

const STAIN_GLSL = `
float stainHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float stainNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(stainHash(i), stainHash(i + vec2(1.0, 0.0)), f.x), mix(stainHash(i + vec2(0.0, 1.0)), stainHash(i + 1.0), f.x), f.y);
}
`;

export type SurfaceMaterial = (THREE.MeshStandardMaterial | THREE.MeshLambertMaterial | THREE.MeshBasicMaterial) & {
  userData: { photoColour?: { value: number } };
};

/**
 * Every number goes in as a uniform, so all surfaces of one kind share one compiled shader and the
 * scene starts quickly.
 */
export function surface(trash: Trash, o: SurfaceOptions): SurfaceMaterial {
  const vertexColors = o.vertexColors ?? false;
  const material: SurfaceMaterial = o.indoor
    ? new THREE.MeshBasicMaterial({ vertexColors })
    : o.matte
      ? new THREE.MeshLambertMaterial({ vertexColors })
      : new THREE.MeshStandardMaterial({ roughness: o.roughness ?? 0.6, metalness: o.metalness ?? 0, vertexColors });
  const indoor = o.indoor;
  const map = typeof indoor === 'object' ? indoor : null;
  const photo = o.photo;
  const photoColour = { value: o.photoColour ?? 1 };
  material.userData.photoColour = photoColour;
  const ao = o.ao;
  const uniforms = {
    uSurf: { value: o.map },
    uTile: { value: new THREE.Vector2(...TILE[o.name]) },
    uBump: { value: (o.bump ?? 0) * 0.02 },
    uBevel: { value: o.bevel ?? 0 },
    uLift: { value: o.lift ?? 0 },
    /** strength, foot height, base height, repeat */
    uAo: { value: new THREE.Vector4(ao?.strength ?? 0, ao?.foot ?? 1, ao?.from ?? 0, ao?.every ?? 4096) },
    uEave: { value: ao?.eave ?? 0 },
    ...(photo && {
      uDiff: { value: photo.diffuse }, uNor: { value: photo.normal }, uPhotoTile: { value: photo.tile },
      uMean: { value: photo.mean }, uPhotoColour: photoColour, uGain: { value: o.gain ?? 1 },
    }),
    ...(map && { uLight: { value: map.texture }, uLightBox: { value: map.box } }),
  };
  const macro = o.macro ?? false;
  const mottle = o.mottle ?? 0;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const declare = (photo ? `uniform sampler2D uDiff;
uniform sampler2D uNor;
uniform vec2 uPhotoTile;
uniform vec3 uMean;
uniform float uPhotoColour;
uniform float uGain;
` : '') + (map ? 'uniform sampler2D uLight;\nuniform vec4 uLightBox;\n' : '') + (mottle ? STAIN_GLSL : '');
    // Indoors: one soft key light from above, the floor's baked shade, and warm light from its lamps.
    const lit = !indoor ? '' : `{
        vec3 n = normalize(vSurfN);
        float shade = 0.6 + 0.42 * max(dot(n, vec3(0.34, 0.86, 0.38)), 0.0);
        ${map ? `vec2 at = vSurf.xz + n.xz * 0.3;
        vec4 baked = texture2D(uLight, (at - uLightBox.xy) * uLightBox.zw);
        float high = max(mod(vSurf.y - ${(0.12).toFixed(2)}, ${FLOOR_H.toFixed(2)}), 0.0);
        float open = mix(baked.r, 1.0, smoothstep(0.15, 1.15, high));
        // Walls fall off towards the floor.
        open *= 1.0 - (1.0 - step(0.6, abs(n.y))) * 0.2 * (1.0 - smoothstep(0.0, 1.1, high));
        vec3 light = vec3(0.3, 0.3, 0.36) + vec3(1.22, 0.92, 0.56) * baked.g;
        diffuseColor.rgb *= light * open * shade;` : 'diffuseColor.rgb *= shade * 0.92;'}
      }`;
    shader.vertexShader = 'uniform float uBevel;\nvarying vec3 vSurf;\nvarying vec3 vSurfN;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      {
        vec4 at = vec4(transformed, 1.0);
        vec3 facing = vec3(normal);
        #ifdef USE_INSTANCING
        // Rounded edges: the corners of a bevel box move in by the radius, whatever the box's size.
        vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        float r = min(uBevel, 0.3 * min(size.x, min(size.y, size.z)));
        transformed -= sign(position) * (vec3(1.0) - abs(normal)) * (r / max(size, vec3(1e-4)));
        at = instanceMatrix * vec4(transformed, 1.0);
        facing = mat3(instanceMatrix) * facing;
        #endif
        vSurf = at.xyz;
        vSurfN = facing;
      }`,
    );
    shader.fragmentShader = `${declare}uniform sampler2D uSurf;
uniform vec2 uTile;
uniform float uBump;
uniform float uLift;
uniform vec4 uAo;
uniform float uEave;
varying vec3 vSurf;
varying vec3 vSurfN;
` + shader.fragmentShader
      .replace('#include <map_fragment>', `
      vec3 facing = abs(normalize(vSurfN));
      vec2 surfUv = facing.y > 0.6 ? vSurf.xz : (facing.x > facing.z ? vSurf.zy : vSurf.xy);
      vec4 surf = texture2D(uSurf, surfUv / uTile);
      ${photo ? `vec2 photoUv = surfUv / uPhotoTile;
      vec3 shot = texture2D(uDiff, photoUv).rgb;
      // Either the photograph as it is (tinted by the surface's colour), or only its grain.
      diffuseColor.rgb *= mix(vec3(dot(shot / max(uMean, vec3(0.02)), vec3(0.333))), shot, uPhotoColour) * mix(1.0, uGain, uPhotoColour);`
      : 'diffuseColor.rgb *= surf.r * 2.0;'}
      ${macro ? 'diffuseColor.rgb *= 0.35 + 1.3 * texture2D(uSurf, surfUv / (uTile * 11.3) + 0.31).r;' : ''}
      ${mottle ? `{
        // Two sizes of soft noise laid over one another, neither in step with the texture.
        float stain = stainNoise(surfUv / 9.0) * 0.65 + stainNoise(surfUv.yx / 2.3 + 17.0) * 0.35;
        diffuseColor.rgb *= 1.0 + (stain - 0.5) * ${mottle.toFixed(2)} * 1.6;
      }` : ''}
      {
        float above = mod(vSurf.y - uAo.z, uAo.w);
        float side = 1.0 - step(0.7, facing.y);
        diffuseColor.rgb *= 1.0 - side * uAo.x * (1.0 - smoothstep(0.0, uAo.y, above));
        diffuseColor.rgb *= 1.0 - side * uEave * smoothstep(2.9, 3.85, above) * (1.0 - step(3.88, above));
      }
      ${lit}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor * surf.b * 2.0, 0.05, 1.0);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += diffuseColor.rgb * uLift;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      ${photo ? `{
        // The map's x and y follow the same axes as the texture coordinates above.
        vec3 bent = texture2D(uNor, surfUv / uPhotoTile).xyz * 2.0 - 1.0;
        vec3 across = facing.y > 0.6 || facing.z >= facing.x ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
        vec3 along = facing.y > 0.6 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
        normal = normalize(normal + mat3(viewMatrix) * (across * bent.x + along * bent.y) * 0.9);
      }` : ''}
      {
        vec3 dx = dFdx(-vViewPosition);
        vec3 dy = dFdy(-vViewPosition);
        vec3 r1 = cross(dy, normal);
        vec3 r2 = cross(normal, dx);
        float det = dot(dx, r1);
        vec3 slope = sign(det) * (dFdx(surf.g) * r1 + dFdy(surf.g) * r2) * uBump;
        normal = normalize(abs(det) * normal - slope);
      }`);
  };
  material.customProgramCacheKey = () => `surface ${mottle} ${macro} ${!!photo} ${indoor === undefined ? 0 : map ? 2 : 1}`;
  return trash.keep(material);
}

/**
 * Glass with a room behind it. The window is one flat box; the shader follows the eye's ray into an
 * imaginary room (back wall, sides, ceiling light, a blind at its own height) and lays a sky
 * reflection over it. The instance colour is the light inside the room.
 */
export function windowGlass(trash: Trash): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ toneMapped: false });
  const varyings = `varying vec3 vWorld;
varying vec3 vOut;
varying vec2 vPane;
varying vec2 vSize;
varying float vSeed;
`;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = varyings + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      {
        vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        bool alongX = size.x > size.z;
        vSize = vec2(alongX ? size.x : size.z, size.y);
        vPane = vec2((alongX ? position.x : position.z) + 0.5, position.y + 0.5) * vSize;
        vSeed = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        vWorld = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
        vOut = normalize(mat3(modelMatrix) * normal);
      }`);
    shader.fragmentShader = varyings + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        vec3 ray = normalize(vWorld - cameraPosition);
        vec3 n = normalize(vOut);
        vec3 along = abs(n.z) > abs(n.x) ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
        float du = dot(ray, along);
        float dv = ray.y;
        float dz = max(-dot(ray, n), 0.02);
        float depth = 3.4;
        float floorAt = -0.9;
        float ceilAt = vSize.y + 0.35;
        float tz = depth / dz;
        float tu = abs(du) < 1e-4 ? 1e5 : (du > 0.0 ? vSize.x - vPane.x : -vPane.x) / du;
        float tv = abs(dv) < 1e-4 ? 1e5 : (dv > 0.0 ? ceilAt - vPane.y : floorAt - vPane.y) / dv;
        float t = min(tz, min(tu, tv));
        vec3 hit = vec3(vPane.x + du * t, vPane.y + dv * t, dz * t);
        vec3 room;
        if (t == tz) {
          room = mix(vec3(0.34, 0.32, 0.29), vec3(0.27, 0.32, 0.34), vSeed);
          // Furniture against the back wall, and a picture or a doorway above it.
          if (hit.y < 0.15 && fract(hit.x * 0.55 + vSeed * 5.0) < 0.55) room *= 0.45;
          if (abs(fract(hit.x * 0.33 + vSeed * 9.0) - 0.5) < 0.13 && hit.y > 0.45 && hit.y < 1.25) room *= 0.62;
        } else if (t == tu) {
          room = vec3(0.24, 0.23, 0.21);
        } else if (dv > 0.0) {
          room = vec3(0.4, 0.39, 0.37);
          if (abs(hit.z - 1.5) < 0.22 && abs(hit.x - vSize.x * 0.5) < vSize.x * 0.3) room = vec3(1.25, 1.1, 0.88);
        } else {
          room = vec3(0.14, 0.12, 0.1);
        }
        // A lit room gives off more than it is painted with.
        room *= (1.0 - 0.35 * hit.z / depth) * diffuseColor.rgb * (1.0 + 1.5 * smoothstep(0.25, 0.8, diffuseColor.r));
        float blind = fract(vSeed * 3.7) < 0.3 ? 0.0 : 0.15 + 0.6 * fract(vSeed * 7.13);
        if (vPane.y > vSize.y * (1.0 - blind)) {
          room = diffuseColor.rgb * 0.55 * (0.86 + 0.14 * step(0.45, fract(vPane.y * 9.0)));
        }
        // Curtains drawn a little way in from the sides of some windows.
        float side = min(vPane.x, vSize.x - vPane.x);
        if (fract(vSeed * 11.3) > 0.55 && side < vSize.x * (0.1 + 0.18 * fract(vSeed * 5.7))) {
          room = diffuseColor.rgb * 0.7 * (0.75 + 0.25 * sin(vPane.x * 38.0));
        }
        // Bright under the ceiling lamps, dimmer towards the floor.
        room *= mix(0.5, 1.18, smoothstep(0.0, 1.0, vPane.y / vSize.y));
        vec3 back = reflect(ray, n);
        float up = back.y;
        vec3 seen = mix(vec3(0.2, 0.25, 0.4), vec3(0.04, 0.08, 0.2), smoothstep(0.0, 0.45, up));
        seen += vec3(0.16, 0.08, 0.04) * smoothstep(0.3, 0.0, up) * max(-back.x, 0.0);
        seen = mix(vec3(0.02, 0.025, 0.035), seen, smoothstep(-0.02, 0.08, up + 0.02 * sin(back.x * 40.0 + back.z * 31.0)));
        float shine = (0.06 + 0.5 * pow(1.0 - min(dz, 1.0), 3.0)) * (1.0 - 0.7 * smoothstep(0.25, 0.8, diffuseColor.r));
        diffuseColor.rgb = mix(room, seen, shine);
      }`);
  };
  material.customProgramCacheKey = () => 'window glass';
  return trash.keep(material);
}
