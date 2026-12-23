/**
 * The settings of the pause screen. The game owns the values; the player's
 * choices are kept here, because the game does not store them. The map is the
 * assembler's: it has to know it before there is an interface.
 */
import { AIDS, aidsOf, POWER, powerOf, type DrivingAids } from '../game/car';
import { horsepower } from './format';
import type { UiGame, UiOptions } from './ports';
import type { Store } from './store';

interface Named {
  id: string;
  label: string;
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

const AID_NAMES: readonly { value: DrivingAids; label: string }[] = [
  { value: 'full', label: 'Full' },
  { value: 'drift', label: 'Drift' },
  { value: 'off', label: 'Off' },
];

export function createSettings(
  game: UiGame,
  store: Store,
  { map, look }: Pick<UiOptions, 'map' | 'look'> = {},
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

  const setAids = (aids: DrivingAids) => game.setAssists(AIDS[aids]);
  // It was a switch once, and what it stored still counts.
  const old = store.get('drivingAids');
  const saved = old === true ? 'full' : old === false ? 'off' : AID_NAMES.find((o) => o.value === old)?.value;
  if (saved) setAids(saved);
  const power = store.get('enginePower');
  if (typeof power === 'number') game.setSettings({ enginePower: powerOf(power) });

  return [
    own('masterVolume', 'Volume'),
    own('musicVolume', 'Music'),
    own('cameraShake', 'Camera shake'),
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
      id: 'drivingAids',
      label: 'Driving aids',
      options: AID_NAMES,
      get: () => aidsOf(game.settings.assists),
      set(aids) {
        setAids(aids as DrivingAids);
        store.set('drivingAids', aids);
      },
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
