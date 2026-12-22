/**
 * Loading real modules with a fall-back to stand-ins, and the boot report.
 *
 * A module is "real" when src/<name>/index.ts exists, imports cleanly, its
 * factory runs without throwing (within a time limit) and the result passes a
 * shape check. Anything else falls back to the stand-in and is recorded with
 * the reason, so the page always boots.
 */

export type ModuleStatus = 'real' | 'stub' | 'failed';

export interface BootEntry {
  status: ModuleStatus;
  /** Why it is not real, or a remark about how it was adapted. */
  note: string;
  ms: number;
}

export type ModuleExports = Record<string, any>;

// Only files that exist end up in this map, so a missing module is not an error.
const loaders = import.meta.glob<ModuleExports>(['../*/index.ts', '!../core/**']);

export const bootReport: Record<string, BootEntry> = {};

export const describeError = (e: unknown): string => {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
};

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Import src/<name>/index.ts if it exists. Null when it is missing or fails to load. */
export async function importModule(name: string): Promise<ModuleExports | null> {
  const key = Object.keys(loaders).find((k) => k.endsWith(`/${name}/index.ts`));
  if (!key) {
    bootReport[name] = { status: 'stub', note: 'no index.ts yet', ms: 0 };
    return null;
  }
  const t0 = performance.now();
  try {
    return await withTimeout(loaders[key](), 30000, `import of ${name}`);
  } catch (e) {
    bootReport[name] = { status: 'failed', note: 'import: ' + describeError(e), ms: performance.now() - t0 };
    console.error(`[boot] ${name}: import failed`, e);
    return null;
  }
}

/**
 * Whether src/<name>/index.ts exists, imports cleanly and exports a function
 * under one of these names. For asking about a module that is not needed now:
 * it leaves no trace in the boot report.
 */
export async function canLoad(name: string, factories: readonly string[]): Promise<boolean> {
  const key = Object.keys(loaders).find((k) => k.endsWith(`/${name}/index.ts`));
  if (!key) return false;
  try {
    const mod = await withTimeout(loaders[key](), 10000, `import of ${name}`);
    return factories.some((f) => typeof mod[f] === 'function');
  } catch (e) {
    console.warn(`[boot] ${name} cannot be offered: ${describeError(e)}`);
    return false;
  }
}

/**
 * Build one module. `make` receives the real module's exports and returns the
 * built thing (or throws); `check` returns a complaint or null; `fallback`
 * builds the stand-in.
 */
export async function build<T>(
  name: string,
  make: (mod: ModuleExports) => T | Promise<T>,
  fallback: () => T | Promise<T>,
  check?: (value: T) => string | null,
  timeoutMs = 30000,
): Promise<T> {
  const t0 = performance.now();
  const mod = await importModule(name);
  if (mod) {
    try {
      const value = await withTimeout(Promise.resolve().then(() => make(mod)), timeoutMs, `${name} factory`);
      const complaint = value === null || value === undefined ? 'factory returned nothing' : check ? check(value) : null;
      if (!complaint) {
        bootReport[name] = { status: 'real', note: '', ms: performance.now() - t0 };
        return value;
      }
      bootReport[name] = { status: 'failed', note: 'shape: ' + complaint, ms: performance.now() - t0 };
      console.error(`[boot] ${name}: ${complaint}`, value);
    } catch (e) {
      bootReport[name] = { status: 'failed', note: describeError(e), ms: performance.now() - t0 };
      console.error(`[boot] ${name}: factory failed`, e);
    }
  }
  return fallback();
}

/** Mark a module as failed after the fact (for example when its update keeps throwing). */
export function demote(name: string, reason: string): void {
  bootReport[name] = { status: 'failed', note: reason, ms: bootReport[name]?.ms ?? 0 };
}

/** Add a remark to a module that loaded (for example how its API was adapted). */
export function remark(name: string, note: string): void {
  const e = bootReport[name];
  if (e) e.note = e.note ? `${e.note}; ${note}` : note;
}

/** Complaint if any of the named members is not a function, else null. */
export function needsFunctions(value: unknown, names: string[]): string | null {
  if (typeof value !== 'object' || value === null) return 'not an object';
  const missing = names.filter((n) => typeof (value as Record<string, unknown>)[n] !== 'function');
  return missing.length ? `missing ${missing.join(', ')}; has ${Object.keys(value).join(', ')}` : null;
}

export function statusMap(target: Record<string, ModuleStatus> = {}): Record<string, ModuleStatus> {
  for (const [k, v] of Object.entries(bootReport)) target[k] = v.status;
  return target;
}

/** Dev-only panel listing which modules are real. F2 toggles it. */
export function showBootReport(root: HTMLElement, startHidden = false): void {
  const el = document.createElement('div');
  el.id = 'boot-report';
  el.style.cssText = 'position:fixed;top:8px;right:8px;max-width:44vw;padding:8px 10px;background:rgba(0,0,0,.72);border:1px solid #333;border-radius:4px;font:11px/1.5 ui-monospace,Consolas,monospace;color:#cfcfcf;z-index:50;white-space:pre-wrap;pointer-events:none';
  if (startHidden) el.style.display = 'none';
  const colour: Record<ModuleStatus, string> = { real: '#7bd88f', stub: '#d8c36b', failed: '#f07178' };
  const render = (): void => {
    el.innerHTML = '';
    const title = document.createElement('div');
    title.textContent = 'modules (F2)';
    title.style.cssText = 'color:#888;margin-bottom:4px';
    el.appendChild(title);
    for (const [name, e] of Object.entries(bootReport)) {
      const row = document.createElement('div');
      const tag = document.createElement('span');
      tag.textContent = (e.status === 'stub' ? 'stand-in' : e.status).padEnd(9);
      tag.style.color = colour[e.status];
      row.appendChild(tag);
      row.appendChild(document.createTextNode(name.padEnd(9) + (e.note ? ' ' + e.note.slice(0, 200) : '')));
      el.appendChild(row);
    }
  };
  render();
  root.appendChild(el);
  window.addEventListener('keydown', (ev) => {
    if (ev.code === 'F2') {
      ev.preventDefault();
      el.style.display = el.style.display === 'none' ? 'block' : 'none';
      render();
    }
  });
  setInterval(render, 2000);
}
