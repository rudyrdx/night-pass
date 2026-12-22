/**
 * Every downloaded texture and sky, in fetch order. Owner: textures.
 * `role` is what the game uses it for; `note` says what it is and how to use it.
 */

/** Maps fetched for every surface: API key -> suffix in the original file name. */
export const MAPS = { Diffuse: 'diff', nor_gl: 'nor_gl', arm: 'arm' };

export const TEXTURES = [
  { id: 'asphalt_02', res: '2k', role: 'road', note: 'Weathered grey asphalt, coarse aggregate, fine cracks.' },
  { id: 'asphalt_04', res: '2k', role: 'road', note: 'Worn, discoloured asphalt with fine aggregate.' },
  { id: 'asphalt_06', res: '2k', role: 'road', note: 'Dirty, scuffed asphalt.' },
  {
    id: 'concrete_layers_02',
    res: '1k',
    role: 'concrete-wall',
    note: 'Grey board-marked concrete, stained, horizontal formwork lines. Seams run horizontally, so keep V vertical.',
  },
  {
    id: 'dark_rock_02',
    res: '1k',
    role: 'rock-face',
    note: 'Dark layered rock with strong relief; already reads as wet. Its diagonal crack repeats every tile: scale up and break up with generated/variation.',
  },
  {
    id: 'rusty_metal_sheet',
    res: '1k',
    role: 'painted-metal',
    note: 'Blue-grey painted sheet with rust bloom, nearly flat normals, metal channel 0, roughness high (mean 0.82). Not for the guard rails: use galvanised_steel.',
  },
  {
    id: 'rusty_metal_04',
    res: '1k',
    role: 'rusty-metal',
    note: 'Dark rust with bare pale metal showing through; the metal channel is a real mask here.',
  },
  { id: 'gravel_stones', res: '1k', role: 'gravel', note: 'Dark grey crushed stone, neutral colour, strong normals.' },
  {
    id: 'concrete',
    res: '1k',
    role: 'tunnel-lining',
    note: 'Sooty concrete with vertical casting joints, 4 m tile, medium roughness (mean 0.51). Joints run vertically, so keep V vertical.',
  },
];

export const SKIES = [
  { id: 'kloppenheim_07_puresky', res: '1k', role: 'ambient', note: 'Overcast night, no ground. For faint ambient light only.' },
];
