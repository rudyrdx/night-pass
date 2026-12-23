/**
 * Facts about the project that more than one module needs. Owner: the lead
 * (kept by the integration architect). Nothing here depends on any module.
 */

/**
 * Where the game's source can be read. The game is licensed AGPL-3.0-or-later
 * (it ships Strudel), which requires that anyone who plays a published copy is
 * offered its source: the credits screen shows this address. Whoever publishes a
 * changed copy has to put the address of their own source here.
 */
export const SOURCE_URL = 'https://github.com/rudyrdx/night-pass';

/** Where a player says how the game ran and felt: a new issue with the form .github/ISSUE_TEMPLATE/playtest.yml. */
export const FEEDBACK_URL = `${SOURCE_URL}/issues/new?template=playtest.yml`;

/** The map the game boots on when none is chosen and the one it falls back to. */
export const DEFAULT_MAP = 'mountain';

/**
 * Maps the game knows by name. A map other than the default is made of its own
 * modules, `src/track-<id>` and `src/world-<id>`, with the same contracts as
 * `src/track` and `src/world`. Best laps, ghosts and targets are kept per map.
 */
export const MAP_IDS = ['mountain', 'city'] as const;
export type MapId = (typeof MAP_IDS)[number];

/**
 * Maps for practising: made like the others and offered in the pause screen after them, but without laps, targets,
 * ghost or demo, and so not on the page where a phone picks a demo.
 */
export const PRACTICE_MAP_IDS: readonly string[] = ['yard'];

/** What the pause screen calls each map. The same as `Track.name`, known before a map is built. */
export const MAP_NAMES: Record<string, string> = { mountain: 'Night Pass', city: 'Glass District', yard: 'Practice yard' };

/** Which tape the car stereo plays on each map; the music module owns the tapes. */
export const MAP_TAPES: Record<string, string> = { mountain: 'trance', city: 'synthwave', yard: 'synthwave' };

/**
 * How much the game spends on the picture. Chosen at start (`?quality=` or the
 * saved setting) and handed to every module's factory as `quality`; a module
 * with no such switch ignores it. Undefined means the module's own default.
 */
export const QUALITY_LEVELS = ['low', 'medium', 'high'] as const;
export type QualityLevel = (typeof QUALITY_LEVELS)[number];
