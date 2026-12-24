import { MAP_IDS, MAP_NAMES, PRACTICE_MAP_IDS, SOURCE_URL } from '../core/project';
import type { DriveMode } from '../core/types';
import { CODE_ALPHABET, CODE_LENGTH } from './coordination';
import type { Room } from './room';
import './menu.css';

export interface Choice {
  drive: DriveMode;
  auto: boolean;
  code?: string;
}

export function menu(root: HTMLElement, map: string, enter: (choice: Choice) => void, leave: (transfer: boolean) => void) {
  root.classList.add('tandem');
  root.innerHTML = `
    <div class="td-screen">
      <section class="td-home">
        <p class="td-tag">Night Pass &nbsp; / &nbsp; 02 drivers</p>
        <h1>Tandem</h1>
        <p class="td-intro">Private free drive. No car contact or saved times.</p>
        <form>
          <label>Course<select name="course"></select></label>
          <div class="td-row">
            <label>Handling<select name="drive"><option value="arcade">Arcade</option><option value="realistic">Realistic</option></select></label>
            <label>Gearbox<select name="gear"><option value="auto">Automatic</option><option value="manual">Manual</option></select></label>
          </div>
          <button class="td-primary" name="create" type="button">Create room</button>
          <div class="td-row">
            <input name="code" placeholder="INVITE CODE" aria-label="Invite code" spellcheck="false" autocomplete="off" autocapitalize="characters" required>
            <button name="join" type="submit">Join room</button>
          </div>
        </form>
        <p role="status" class="td-note"></p>
        <p class="td-small">Match the host’s course, handling and gearbox. Direct connections can reveal your IP address. Only join drivers you trust.</p>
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
            <button class="td-copy">Copy code</button>
          </div>
          <p class="td-feedback" role="status"></p>
        </div>
        <div class="td-controls">
          <button class="td-primary td-resume">Resume driving &nbsp; Esc</button>
          <p class="td-hint">The room keeps running while this menu is open.</p>
        </div>
        <div class="td-controls">
          <p class="td-details"></p>
          <p class="td-alert" role="status"></p>
          <button class="td-transfer" hidden>Transfer host and leave</button>
          <button class="td-leave">Leave room</button>
        </div>
        <p class="td-small">WASD / Arrows to drive &nbsp; · &nbsp; Space to slide<br>Enter to reset &nbsp; · &nbsp; C for camera &nbsp; · &nbsp; M for music<br>E / Q to shift up or down in manual</p>
      </section>
    </div>
    <div class="td-hud" hidden>
      <div><span class="td-role"></span> <span class="td-code"></span><br><span class="td-status"></span></div>
      <button type="button" class="td-room" aria-haspopup="dialog" aria-label="Room menu">Room &nbsp; Esc</button>
      <strong class="td-speed"></strong>
      <div class="td-notice" role="status"></div>
    </div>`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const screen = get('.td-screen'), home = get('.td-home'), panel = get('.td-panel'), hud = get('.td-hud');
  const note = get('.td-note'), notice = get('.td-notice'), codeText = get('.td-code');
  const role = get('.td-role'), seat = get('.td-seat'), status = get('.td-status'), speed = get('.td-speed');
  const details = get('.td-details'), transfer = get<HTMLButtonElement>('.td-transfer');
  const form = get<HTMLFormElement>('form');
  const select = (key: string) => get<HTMLSelectElement>('select[name=' + key + ']');
  const course = select('course'), drive = select('drive'), gear = select('gear');
  const code = get<HTMLInputElement>('[name=code]'), share = get<HTMLInputElement>('.td-share');
  const feedback = get('.td-feedback'), warning = get('.td-alert'), resume = get('.td-resume');
  code.maxLength = CODE_LENGTH + 2;
  for (const id of [...MAP_IDS, ...PRACTICE_MAP_IDS]) course.add(new Option(MAP_NAMES[id], id));
  course.value = map;
  const url = new URL(location.href);
  if (url.searchParams.get('drive') === 'realistic') drive.value = 'realistic';
  if (url.searchParams.get('gear') === 'manual') gear.value = 'manual';
  course.onchange = () => {
    const next = new URL(location.href);
    next.searchParams.set('map', course.value);
    next.searchParams.set('drive', drive.value);
    next.searchParams.set('gear', gear.value);
    location.assign(next);
  };
  url.searchParams.set('lobby', '0');
  get<HTMLAnchorElement>('.td-solo').href = url.href;
  get<HTMLAnchorElement>('.td-source').href = SOURCE_URL;
  let inRoom = false;
  let menuOpen = false;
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
  }

  function start(join: boolean) {
    const invite = code.value.trim().replace(/[ -]/g, '').toUpperCase();
    if (join && (invite.length !== CODE_LENGTH || [...invite].some(c => !CODE_ALPHABET.includes(c)))) {
      note.textContent = 'Check the eight characters in the invite code.';
      code.focus();
      return;
    }
    (document.activeElement as HTMLElement | null)?.blur();
    busy(true);
    note.textContent = join ? 'Joining room…' : 'Creating room…';
    get('.td-config').textContent = [course, drive, gear].map(el => el.selectedOptions[0].text).join(' · ');
    enter({ drive: drive.value as DriveMode, auto: gear.value === 'auto', code: join ? invite : undefined });
  }
  form.onsubmit = event => { event.preventDefault(); start(true); };
  get('[name=create]').onclick = () => start(false);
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
  transfer.onclick = () => leave(true);
  get('.td-leave').onclick = () => leave(false);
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
    exit(message: string) {
      busy(false);
      inRoom = menuOpen = false;
      panel.hidden = hud.hidden = true;
      home.hidden = screen.hidden = false;
      note.textContent = message;
    },
    update(s: ReturnType<Room['status']>, kmh: number, gear: number, info: string) {
      if (!s.code) return;
      if (!inRoom) {
        inRoom = true;
        home.hidden = screen.hidden = true;
        hud.hidden = false;
      }
      const title = s.role === 'host' ? 'Host' : 'Guest';
      if (role.textContent !== title) role.textContent = seat.textContent = title;
      // Leave selected text intact between HUD refreshes.
      if (share.value !== s.code) {
        share.value = s.code;
        codeText.textContent = s.code;
      }
      if (status.textContent !== s.message) status.textContent = s.message;
      if (notice.textContent !== s.note) notice.textContent = warning.textContent = s.note;
      speed.textContent = Math.round(Math.abs(kmh)) + ' km/h · ' + (gear === -1 ? 'R' : gear || 'N');
      transfer.hidden = s.role !== 'host' || !s.ready;
      details.textContent = s.message + ' · ' + info;
    },
  };
}
