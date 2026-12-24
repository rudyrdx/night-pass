/**
 * The settings of the pause screen. The game owns the values; the player's
 * choices are kept here, because the game does not store them. The map is the
 * assembler's: it has to know it before there is an interface.
 */
import { degreesAcross, FOV, fovOf } from '../camera/fov';
import { DRIVE_MODES, GEAR_MODES, type DriveMode, type GearMode } from '../core/types';
import { driveOf, POWER, powerOf } from '../game/car';
import type { Hints } from './controls';
import { horsepower } from './format';
import { DRIVE_NAMES, GEAR_NAMES, gearModeOf } from './modes';
import type { UiGame, UiOptions } from './ports';
import type { Store } from './store';

interface Named {
  id: string;
  label: string;
  /** One short line under the row: what the choice means, or that it has to wait. Empty when there is nothing to say. */
  note?(): string;
}
export type Row =
  | (Named & {
      kind: 'level';
      /** From 0 to 1 in steps of 5% unless it says otherwise. */
      min?: number;
      max?: number;
      step?: number;
      /** Step of the mouse, if finer. */
      fine?: number;
      /** The value as text, if it is not a percentage. */
      format?(value: number): string;
      get(): number;
      set(value: number): void;
    })
  | (Named & { kind: 'switch'; get(): boolean; set(on: boolean): void })
  | (Named & {
      kind: 'choice';
      options: readonly { readonly value: string; readonly label: string }[];
      get(): string;
      set(value: string): void;
    });

/** Longest note that fits under the values, in characters. */
export const NOTE_LENGTH = 24;
const WAITS = 'From the next restart';
const DRIVE_NOTES: Readonly<Record<DriveMode, string>> = {
  arcade: 'Easy drifts, for points',
  realistic: 'Closer to a real car',
};
/** In manual the keys are what a player has to know. */
function gearNote(mode: GearMode, hints?: Pick<Hints, 'shifts'>): string {
  if (mode === 'automatic') return 'Changes gear for you';
  const { up, down } = hints?.shifts() ?? {};
  const keys = `Shift up ${up}, down ${down}`;
  return up && down && keys.length <= NOTE_LENGTH ? keys : 'You change gear yourself';
}

export function createSettings(
  game: UiGame,
  store: Store,
  { map, look, demo }: Pick<UiOptions, 'map' | 'look' | 'demo'> = {},
  hints?: Pick<Hints, 'shifts'>,
): Row[] {
  const level = (
    id: 'masterVolume' | 'musicVolume' | 'cameraShake' | 'tapeLook',
    label: string,
    get: () => number,
    set: (value: number) => void,
  ): Row => {
    const saved = store.get(id);
    if (typeof saved === 'number' && saved >= 0 && saved <= 1) set(saved);
    return {
      kind: 'level',
      id,
      label,
      fine: 0.01,
      get,
      set(value) {
        set(value);
        store.set(id, value);
      },
    };
  };

  const own = (id: 'masterVolume' | 'musicVolume' | 'cameraShake', label: string): Row =>
    level(id, label, () => game.settings[id], (value) => game.setSettings({ [id]: value }));

  /** A choice about the car that is not on the road yet. The demo has a car of its own: there nothing waits. */
  const waits = (waiting: boolean) => waiting && !demo?.on;
  const setDrive = (drive: DriveMode) => game.setAssists({ drive });
  const setGears = (mode: GearMode) => game.setAssists({ autoShift: mode === 'automatic' });
  setDrive(DRIVE_MODES.find((m) => m === store.get('driveMode')) ?? 'arcade');
  setGears(GEAR_MODES.find((m) => m === store.get('gearMode')) ?? 'automatic');
  // What was chosen under "Driving aids", which this replaces, is dropped: everybody starts in Arcade.
  if (store.get('drivingAids') !== undefined) store.set('drivingAids', undefined);
  const power = store.get('enginePower');
  if (typeof power === 'number') game.setSettings({ enginePower: powerOf(power) });
  const fov = store.get('fieldOfView');
  if (typeof fov === 'number') game.setSettings({ fieldOfView: fovOf(fov) });

  return [
    own('masterVolume', 'Volume'),
    own('musicVolume', 'Music'),
    own('cameraShake', 'Camera shake'),
    {
      kind: 'level',
      id: 'fieldOfView',
      label: 'Field of view',
      min: FOV.min,
      max: FOV.max,
      step: FOV.step,
      fine: 1,
      // The setting is the driver's view; shown is what the view in use makes of it.
      format: (value) => `${Math.round(degreesAcross(value, game.cameraMount))}°`,
      get: () => game.settings.fieldOfView,
      set(value) {
        game.setSettings({ fieldOfView: fovOf(value) });
        store.set('fieldOfView', fovOf(value));
      },
    },
    ...(look
      ? [
          level('tapeLook', 'Tape look', look.get, (value) => {
            look.set(value);
            game.setSettings({}); // Draws a few more frames, also during a pause: the change is meant to be seen.
          }),
        ]
      : []),
    {
      kind: 'choice',
      id: 'driveMode',
      label: 'Drive mode',
      options: DRIVE_MODES.map((value) => ({ value, label: DRIVE_NAMES[value] })),
      get: () => driveOf(game.settings.assists),
      set(mode) {
        setDrive(mode as DriveMode);
        store.set('driveMode', mode);
      },
      note() {
        const mode = driveOf(game.settings.assists);
        return waits(mode !== driveOf(game.lap)) ? WAITS : DRIVE_NOTES[mode];
      },
    },
    {
      kind: 'choice',
      id: 'gearMode',
      label: 'Gear mode',
      options: GEAR_MODES.map((value) => ({ value, label: GEAR_NAMES[value] })),
      get: () => gearModeOf(game.settings.assists),
      set(mode) {
        setGears(mode as GearMode);
        store.set('gearMode', mode);
      },
      note: () => gearNote(gearModeOf(game.settings.assists), hints),
    },
    {
      kind: 'level',
      id: 'enginePower',
      label: 'Engine power',
      min: POWER.min,
      max: POWER.max,
      step: POWER.step,
      format: horsepower,
      get: () => game.settings.enginePower,
      set(value) {
        game.setSettings({ enginePower: powerOf(value) });
        store.set('enginePower', powerOf(value));
      },
      note: () => (waits(game.settings.enginePower !== game.lap.power) ? WAITS : ''),
    },
    ...mapRow(map),
  ];
}

/** Only when there is something to choose. */
function mapRow(map: UiOptions['map']): Row[] {
  if (!map?.list || map.list.length < 2) return [];
  let chosen = map.id;
  return [
    {
      kind: 'choice',
      id: 'map',
      label: 'Map',
      options: map.list.map(({ id, name }) => ({ value: id, label: name })),
      get: () => chosen,
      set(id) {
        chosen = id;
        map.set(id); // Starts the page again on the other map.
      },
    },
  ];
}
