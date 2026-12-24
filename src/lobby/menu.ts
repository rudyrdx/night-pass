import { MAP_IDS, MAP_NAMES, PRACTICE_MAP_IDS, SOURCE_URL } from '../core/project';
import type { DriveMode } from '../core/types';
import type { UiPad } from '../ui/pad';
import { CODE_LENGTH } from './coordination';
import { isCode, plainCode, remote } from './remote';
import type { Room } from './room';
import './menu.css';

export interface Choice {
  drive: DriveMode;
  auto: boolean;
  code?: string;
}

interface MenuOptions {
  map: string;
  /** What the player drives alone. The address can say otherwise: a change of course loads the page again. */
  drive: DriveMode;
  auto: boolean;
  pad: UiPad | null;
  enter(choice: Choice): void;
  leave(how: 'leave' | 'close' | 'handoff'): void;
}

/** A code already written outlives the change of course. */
const KEPT = 'np.lobby.code';
/** After the last change of course, ms: whoever goes through the list with the arrows is not taken away at the first one. */
const SETTLE = 900;

const KEYS = `WASD / Arrows to drive &nbsp; · &nbsp; Space to slide<br>Enter to reset &nbsp; · &nbsp; C for camera &nbsp; · &nbsp; M for music<br>E / Q to shift up or down in manual`;

export function menu(root: HTMLElement, { map, pad, enter, leave, ...own }: MenuOptions) {
  root.classList.add('tandem');
  root.innerHTML = `
    <div class="td-screen">
      <section class="td-home">
        <p class="td-tag">Night Pass &nbsp; / &nbsp; 02 drivers</p>
        <h1>Tandem</h1>
        <p class="td-intro">Free drive with a friend. No car contact or saved times.</p>
        <form>
          <label>Course<select name="course"></select></label>
          <div class="td-row">
            <label>Handling<select name="drive"><option value="arcade">Arcade</option><option value="realistic">Realistic</option></select></label>
            <label>Gearbox<select name="gear"><option value="auto">Automatic</option><option value="manual">Manual</option></select></label>
          </div>
          <p class="td-privacy">The other driver can see your network address (IP). Only drive with people you trust.</p>
          <button class="td-primary" name="create" type="button">Create room</button>
          <div class="td-row">
            <input name="code" placeholder="ROOM CODE" aria-label="Room code" spellcheck="false" autocomplete="off" autocapitalize="characters">
            <button name="join" type="submit">Join room</button>
          </div>
          <div class="td-letters" role="group" aria-label="Letters of the room code"></div>
        </form>
        <p role="status" class="td-note"></p>
        <button class="td-cancel" type="button" hidden>Cancel</button>
        <p class="td-small td-match">To join, choose the course, handling and gearbox the host has.</p>
        <div class="td-links"><a class="td-solo">Play solo</a><a class="td-source" target="_blank" rel="noopener noreferrer">Source</a></div>
      </section>
      <section class="td-panel" role="dialog" aria-labelledby="td-title" hidden>
        <header>
          <p class="td-tag">Tandem &nbsp; / &nbsp; <span class="td-seat"></span></p>
          <h2 id="td-title">Room</h2>
          <p class="td-config"></p>
        </header>
        <div>
          <div class="td-invite">
            <label>Room code<input class="td-share" readonly></label>
            <button class="td-copy" type="button">Copy code</button>
          </div>
          <p class="td-feedback" role="status"></p>
        </div>
        <div class="td-controls">
          <button class="td-primary td-resume" type="button"></button>
          <p class="td-hint"></p>
        </div>
        <div class="td-controls">
          <p class="td-details"></p>
          <p class="td-alert" role="status"></p>
          <button class="td-transfer" type="button" hidden>Hand the room over and leave</button>
          <button class="td-leave" type="button"></button>
        </div>
        <p class="td-small td-help"></p>
      </section>
    </div>
    <div class="td-hud" hidden>
      <div><span class="td-role"></span> <span class="td-code"></span><br><span class="td-status"></span></div>
      <button type="button" class="td-room" aria-haspopup="dialog" aria-label="Room menu"></button>
      <strong class="td-speed"></strong>
      <div class="td-notice" role="status"></div>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const screen = get('.td-screen'), home = get('.td-home'), panel = get('.td-panel'), hud = get('.td-hud');
  const note = get('.td-note'), notice = get('.td-notice'), codeText = get('.td-code');
  const role = get('.td-role'), seat = get('.td-seat'), status = get('.td-status'), speed = get('.td-speed');
  const details = get('.td-details'), transfer = get('.td-transfer'), out = get('.td-leave'), hint = get('.td-hint');
  const form = get<HTMLFormElement>('form');
  const select = (key: string) => get<HTMLSelectElement>('select[name=' + key + ']');
  const course = select('course'), drive = select('drive'), gear = select('gear');
  const code = get<HTMLInputElement>('[name=code]'), share = get<HTMLInputElement>('.td-share');
  const create = get('[name=create]'), join = get('[name=join]'), cancel = get('.td-cancel');
  const feedback = get('.td-feedback'), warning = get('.td-alert'), resume = get('.td-resume');
  code.maxLength = CODE_LENGTH + 2;
  try {
    code.value = sessionStorage.getItem(KEPT) ?? '';
    sessionStorage.removeItem(KEPT);
  } catch {
    // Blocked: written again, then.
  }
  for (const id of [...MAP_IDS, ...PRACTICE_MAP_IDS]) course.add(new Option(MAP_NAMES[id], id));
  course.value = map;
  const url = new URL(location.href);
  drive.value = url.searchParams.get('drive') ?? own.drive;
  if (!drive.value) drive.value = own.drive;
  gear.value = (url.searchParams.get('gear') ?? (own.auto ? 'auto' : 'manual')) === 'manual' ? 'manual' : 'auto';

  // A course is a set of files of its own: the page loads again for it.
  let settling = 0;
  function load() {
    clearTimeout(settling);
    const next = new URL(location.href);
    next.searchParams.set('map', course.value);
    next.searchParams.set('drive', drive.value);
    next.searchParams.set('gear', gear.value);
    try {
      sessionStorage.setItem(KEPT, plainCode(code.value));
    } catch {
      // Written again, then.
    }
    location.assign(next);
  }
  course.onchange = () => {
    clearTimeout(settling);
    if (course.value === map) return void (note.textContent = '');
    note.textContent = 'Loading ' + MAP_NAMES[course.value] + '…';
    settling = window.setTimeout(load, SETTLE);
  };
  if (import.meta.env.MODE === 'lobby') url.searchParams.set('lobby', '0');
  else url.searchParams.delete('lobby');
  get<HTMLAnchorElement>('.td-solo').href = url.href;
  get<HTMLAnchorElement>('.td-source').href = SOURCE_URL;
  let inRoom = false;
  let menuOpen = false;
  let leaving: 'leave' | 'close' = 'leave';

  const page = remote({
    open: () => menuOpen ? panel : inRoom ? null : home,
    first: () => menuOpen ? resume : !cancel.hidden ? cancel : code.value ? join : create,
    back: () => { if (menuOpen) toggle(); else if (!cancel.hidden) cancel.click(); },
    code, join, letters: get('.td-letters'),
  }, pad);

  /** Which buttons or keys to name: those of what the player has in hand. */
  function hints() {
    const inHand = pad?.getPad()?.active ? pad : null;
    root.classList.toggle('td-pad', !!inHand);
    const rows = inHand?.padRows() ?? [];
    const key = (action: string) => rows.find(r => r.action === action)?.keys[0];
    const open = inHand ? key('pause') ?? '' : 'Esc';
    resume.textContent = 'Resume driving \u00a0 ' + (inHand ? page.names().back : open);
    get('.td-room').textContent = 'Room \u00a0 ' + open;
    const help = get('.td-help');
    if (!inHand) help.innerHTML = KEYS;
    else {
      help.textContent = (['throttle', 'brake', 'steer', 'handbrake', 'respawn', 'camera', 'shiftUp', 'shiftDown'] as const)
        .flatMap(a => key(a) ? key(a) + ' ' + (a === 'respawn' ? 'reset' : rows.find(r => r.action === a)!.label.toLowerCase()) : []).join(' \u00a0·\u00a0 ');
    }
  }
  pad?.onPadChange(hints);
  hints();

  function toggle() {
    if (!inRoom) return;
    menuOpen = !menuOpen;
    screen.hidden = panel.hidden = !menuOpen;
    hud.hidden = menuOpen;
    feedback.textContent = '';
    if (menuOpen) {
      screen.scrollTop = 0;
      resume.focus();
    }
  }
  function busy(value: boolean) {
    for (const el of form.querySelectorAll('select, button, input')) el.toggleAttribute('disabled', value);
    cancel.hidden = !value;
    page.shut();
    if (value) cancel.focus();
  }

  function start(joining: boolean) {
    const invite = plainCode(code.value);
    if (joining && !isCode(invite)) {
      note.textContent = invite ? 'A room code has eight letters and digits, without I, O, 0 and 1.' : 'Write the code you got from the host.';
      code.focus();
      return;
    }
    if (course.value !== map) return load(); // The course is still on its way.
    busy(true);
    note.textContent = joining ? 'Looking for the room. This can take half a minute…' : 'Creating the room…';
    get('.td-config').textContent = [course, drive, gear].map(el => el.selectedOptions[0].text).join(' · ');
    enter({ drive: drive.value as DriveMode, auto: gear.value === 'auto', code: joining ? invite : undefined });
  }
  form.onsubmit = event => { event.preventDefault(); start(true); };
  create.onclick = () => start(false);
  cancel.onclick = () => leave('leave');
  get('.td-room').onclick = resume.onclick = toggle;
  // Let native buttons, links and the join form handle activation before driving resumes.
  root.addEventListener('keydown', event => {
    if (menuOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation();
    }
  });
  // On the window, because the cursor may be nowhere yet, and before the car hears it.
  window.addEventListener('keydown', event => {
    if (!page.key(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
  transfer.onclick = () => leave('handoff');
  out.onclick = () => leave(leaving);
  share.onfocus = share.onclick = () => share.select();
  get('.td-copy').onclick = async () => {
    const invite = share.value;
    try {
      await navigator.clipboard.writeText(invite);
      if (menuOpen && share.value === invite) feedback.textContent = 'Room code copied.';
    } catch {
      if (!menuOpen || share.value !== invite) return;
      share.focus();
      share.select();
      feedback.textContent = 'Code selected. Use Copy on your device or press Ctrl+C / ⌘C.';
    }
  };

  return {
    toggle,
    get driving() { return inRoom && !menuOpen; },
    /** Every frame. */
    frame: page.frame,
    /** `rejoin`: the code of a room that goes on. */
    exit(message: string, rejoin?: string) {
      busy(false);
      inRoom = menuOpen = false;
      panel.hidden = hud.hidden = true;
      home.hidden = screen.hidden = false;
      if (rejoin) code.value = rejoin;
      note.textContent = message;
      (rejoin ? join : create).focus();
    },
    update(s: ReturnType<Room['status']>, kmh: number, gear: number, info: string) {
      if (!s.code) return;
      if (!inRoom) {
        inRoom = true;
        (document.activeElement as HTMLElement | null)?.blur();
        home.hidden = screen.hidden = true;
        hud.hidden = false;
        code.value = '';
      }
      const host = s.role === 'host';
      const title = host ? 'Host' : 'Guest';
      if (role.textContent !== title) role.textContent = seat.textContent = title;
      // Leave selected text intact between HUD refreshes.
      if (share.value !== s.code) {
        share.value = s.code;
        codeText.textContent = s.code;
      }
      if (status.textContent !== s.message) status.textContent = s.message;
      if (notice.textContent !== s.note) notice.textContent = warning.textContent = s.note;
      speed.textContent = Math.round(Math.abs(kmh)) + ' km/h · ' + (gear === -1 ? 'R' : gear || 'N');
      transfer.hidden = !host || !s.ready;
      // Alone, leaving ends the room anyway.
      leaving = host && s.ready ? 'close' : 'leave';
      const words = !host ? 'Leave room' : s.ready ? 'Close the room for both' : 'Close room';
      if (out.textContent !== words) out.textContent = words;
      const waiting = host && !s.ready;
      const says = waiting ? 'Send the code to your friend. You can switch to another window for that: the room waits ten minutes.'
        : 'The room keeps running while this menu is open. Do not switch to another window for more than six seconds, or you lose your seat.';
      if (hint.textContent !== says) hint.textContent = says;
      details.textContent = s.message + ' · ' + info;
    },
  };
}
