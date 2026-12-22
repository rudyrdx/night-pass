/**
 * Strudel's bundle expects a page (`window`, `document`) at import time. It is
 * only ever imported in a Web Worker, or in Node for the tests, so give it the
 * little it asks for. Import this BEFORE '@strudel/web'.
 */
const g = globalThis as unknown as { window?: unknown; document?: unknown };
if (typeof g.window === 'undefined') g.window = { addEventListener() {} };
if (typeof g.document === 'undefined') g.document = { addEventListener() {}, dispatchEvent() {} };
export {};
