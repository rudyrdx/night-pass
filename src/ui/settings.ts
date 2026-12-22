/**
 * The settings of the pause screen. The game owns the values; the player's
 * choices are kept here, because the game does not store them. The map is the
 * assembler's: it has to know it before there is an interface.
 */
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

  // One switch for the three aids. The gearbox is not one of them: pressing a
  // shift key takes over from the automatic by itself.
  const usualHelp = game.settings.assists.steeringHelp || 0.7;
  const setAids = (on: boolean) =>
    game.setAssists({ abs: on, tractionControl: on, steeringHelp: on ? usualHelp : 0 });
  const saved = store.get('drivingAids');
  if (typeof saved === 'boolean') setAids(saved);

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
      kind: 'switch',
      id: 'drivingAids',
      label: 'Driving aids',
      get() {
        const { abs, tractionControl, steeringHelp } = game.settings.assists;
        return abs || tractionControl || steeringHelp > 0;
      },
      set(on) {
        setAids(on);
        store.set('drivingAids', on);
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
