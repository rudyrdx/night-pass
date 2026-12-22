/**
 * Credits, read at run time from the lists the asset builders write next to
 * their files. Those lists are not under our control, so reading is tolerant:
 * a missing or unreadable list is skipped, and only http(s) links are made
 * clickable.
 */
import { CharLine } from './chargen';
import type { Hints } from './controls';
import { button, el } from './dom';
import type { UiOptions } from './ports';

export interface Credit {
  title: string;
  author: string;
  licence: string;
  licenceUrl?: string;
  url?: string;
  /** The file was changed for the game. CC BY asks for that to be said. */
  edited?: boolean;
}

export interface CreditGroup {
  heading: string;
  credits: Credit[];
}

/** Libraries that are part of the finished game. Kept by hand: package files are not shipped. */
const SOFTWARE: CreditGroup = {
  heading: 'Software',
  credits: [
    { title: 'three.js', author: 'three.js authors', licence: 'MIT', licenceUrl: 'https://github.com/mrdoob/three.js/blob/dev/LICENSE', url: 'https://threejs.org' },
    { title: 'Strudel', author: 'Strudel contributors', licence: 'AGPL-3.0-or-later', licenceUrl: 'https://www.gnu.org/licenses/agpl-3.0.html', url: 'https://codeberg.org/uzu/strudel' },
  ],
};

const LISTS: [heading: string, path: string][] = [
  ['Engine recordings', 'assets/audio/engine/bank.json'],
  ['Other sounds', 'assets/audio/sfx/manifest.json'],
  ['Surfaces', 'assets/textures/manifest.json'],
];

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLink = (v: string): boolean => /^https?:\/\//i.test(v);

function text(d: Dict, ...names: string[]): string {
  for (const n of names) {
    const v = d[n];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const list = v
        .map((x) => (typeof x === 'string' ? x : isDict(x) ? text(x, 'name', 'author', 'title') : ''))
        .filter(Boolean);
      if (list.length) return list.join(', ');
    }
  }
  return '';
}

function link(d: Dict, ...names: string[]): string | undefined {
  for (const n of names) {
    const v = d[n];
    if (typeof v === 'string' && isLink(v.trim())) return v.trim();
  }
  return undefined;
}

const LICENCES: Record<string, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'CC-BY-3.0': 'https://creativecommons.org/licenses/by/3.0/',
};
/** "CC BY 4.0", "cc-by-4.0" -> "CC-BY-4.0"; "CC0" -> "CC0-1.0". */
function licenceId(name: string): string {
  const id = name.trim().toUpperCase().replace(/[\s_]+/g, '-');
  return id === 'CC0' ? 'CC0-1.0' : id;
}

function toCredit(entry: unknown, key = ''): Credit | null {
  if (typeof entry === 'string') return { title: entry, author: '', licence: '', url: isLink(entry) ? entry : undefined };
  if (!isDict(entry)) return null;
  const licence = text(entry, 'licence', 'license');
  const source = text(entry, 'source');
  return {
    title: text(entry, 'title', 'name') || (source && !isLink(source) ? source : '') || key || text(entry, 'id', 'file'),
    author: text(entry, 'authors', 'author', 'artist', 'by'),
    licence,
    licenceUrl: link(entry, 'licenceUrl', 'licenseUrl', 'licence_url') ?? LICENCES[licenceId(licence)],
    url: link(entry, 'source', 'sourceUrl', 'url', 'page', 'link'),
    ...(text(entry, 'changes') && { edited: true }),
  };
}

/** Finds the entries in any of the shapes the lists use: an array, or a map by id, bare or under a name. */
export function readCredits(data: unknown): Credit[] {
  let entries: [string, unknown][] = [];
  if (Array.isArray(data)) entries = data.map((e): [string, unknown] => ['', e]);
  else if (isDict(data)) {
    const nested = ['source', 'sources', 'credits', 'textures', 'sounds', 'sfx', 'assets', 'files', 'items']
      .map((n) => data[n])
      .find((v) => Array.isArray(v) || (isDict(v) && Object.values(v).some(isDict)));
    if (nested !== undefined) return readCredits(nested);
    entries = Object.entries(data).filter(([, v]) => isDict(v));
  }
  // Several files cut from one recording are one credit.
  const byPlace = new Map<string, { credit: Credit; titles: Set<string> }>();
  for (const [key, entry] of entries) {
    const c = toCredit(entry, key);
    if (!c || !c.title) continue;
    const place = c.url ? `${c.url}|${c.author}` : `${c.title}|${c.author}|${c.licence}`;
    const seen = byPlace.get(place);
    if (!seen) {
      byPlace.set(place, { credit: c, titles: new Set([c.title]) });
      continue;
    }
    seen.titles.add(c.title);
    if (c.edited) seen.credit.edited = true;
  }
  return [...byPlace.values()].map(({ credit, titles }) => ({ ...credit, title: [...titles].join(', ') }));
}

export async function loadCredits(base: string = import.meta.env.BASE_URL): Promise<CreditGroup[]> {
  const groups = await Promise.all(
    LISTS.map(async ([heading, path]): Promise<CreditGroup> => {
      try {
        const res = await fetch(base + path);
        // A development server answers a missing file with a page, so the type matters.
        if (!res.ok || !/json/i.test(res.headers.get('content-type') ?? '')) return { heading, credits: [] };
        return { heading, credits: readCredits(await res.json()) };
      } catch {
        return { heading, credits: [] };
      }
    }),
  );
  return [...groups.filter((g) => g.credits.length > 0), SOFTWARE];
}

function anchor(label: string, url: string | undefined): Node | string {
  if (!url) return label;
  const a = el('a', '', label);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

/** "https://www.example.org/a/thing" -> "example.org/a/thing" */
function shortUrl(url: string): string {
  let out = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // Keep it as written.
  }
  return out.length > 64 ? out.slice(0, 61) + '...' : out;
}

/** "asphalt_02, asphalt_04" -> "Asphalt 02, asphalt 04" */
function readable(title: string): string {
  const t = title.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export interface CreditsPanel {
  readonly element: HTMLElement;
  open(): void;
  close(): void;
  /** One press further up (-1) or down (+1). */
  scroll(direction: number): void;
  /** After the player changed between keys and controller. */
  refresh(): void;
}

/** The address if it can be opened, for the source of the game and for feedback. */
export const webAddress = (url: string | undefined): string | undefined =>
  url && /^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : undefined;

/** The licence texts that are published next to the game. `node tools/credits/build.mjs` writes them. */
const TEXTS: [label: string, file: string][] = [
  ['licence', 'LICENSE.txt'],
  ['credits in full', 'CREDITS.txt'],
  ['notices of the software used', 'THIRD-PARTY-NOTICES.txt'],
];

/** One line per thing to open: the source, the way to answer, the texts. */
function linkLines(sourceUrl?: string, feedbackUrl?: string): HTMLElement {
  const line = (label: string, address: string | undefined) => {
    const url = webAddress(address);
    return url ? [`${label}: `, anchor(shortUrl(url), url), el('br')] : [];
  };
  const texts = TEXTS.flatMap(([label, file], i) => [i ? ', ' : '', anchor(label, import.meta.env.BASE_URL + file)]);
  return el('p', '', ...line('Source code of this game', sourceUrl), ...line('Feedback', feedbackUrl), 'To read: ', ...texts);
}

export function createCredits(
  hints: Hints,
  back: () => void,
  { sourceUrl, feedbackUrl }: Pick<UiOptions, 'sourceUrl' | 'feedbackUrl'> = {},
): CreditsPanel {
  const leave = new CharLine();
  const refresh = () => leave.set(`${hints.back()} `, ['back', 'dim']);
  refresh();
  // Names and links need real text: accents, lower case, and something to click.
  const list = el('div', 'np-scroll');
  list.tabIndex = 0;
  list.setAttribute('aria-label', 'Third-party files');
  list.setAttribute('role', 'region');
  const element = el(
    'section',
    'np-panel np-credits',
    list,
    button('Back', back, leave.element),
  );
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-label', 'Credits');
  element.hidden = true;

  const show = (groups: CreditGroup[]) => {
    list.replaceChildren(
      linkLines(sourceUrl, feedbackUrl),
      ...groups.map((g) => {
        const table = el('table');
        const head = el('tr', '', ...['Name', 'Author', 'Licence', 'Link'].map((h) => {
          const th = el('th', '', h);
          th.scope = 'col';
          return th;
        }));
        table.append(
          el('caption', '', g.heading),
          el('thead', '', head),
          el('tbody', '', ...g.credits.map((c) =>
            el(
              'tr',
              '',
              el('td', '', readable(c.title) + (c.edited ? ' (edited)' : '')),
              el('td', '', c.author || 'Not recorded'),
              el('td', '', anchor(c.licence || 'Not recorded', c.licenceUrl)),
              el('td', '', c.url ? anchor(shortUrl(c.url), c.url) : 'Not recorded'),
            ),
          )),
        );
        return table;
      }),
    );
  };

  return {
    element,
    open() {
      element.hidden = false;
      list.scrollTop = 0;
      list.focus();
      // Read again each time: cheap, and never out of date.
      void loadCredits().then(show);
    },
    close() {
      element.hidden = true;
    },
    scroll: (direction) => list.scrollBy({ top: direction * 80 }),
    refresh,
  };
}
