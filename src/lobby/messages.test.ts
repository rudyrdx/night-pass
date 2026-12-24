import { expect, it } from 'vitest';
import type { LobbyError } from './coordination';
import { ended, expired, refused, silent, unreached } from './messages';

const errors: LobbyError[] = ['invalid', 'denied', 'missing', 'full', 'mismatch', 'stale', 'unready', 'busy', 'unavailable', 'blocked', 'clock'];

it('has a sentence for everything that can go wrong, in words a player knows', () => {
  const all = [
    ...errors.flatMap(error => [refused({ error }), ended({ error }), refused({ error, message: 'Wait a moment.' })]),
    silent(true), silent(false),
    expired(true, true), expired(true, false), expired(false, true), expired(false, false),
    unreached(true), unreached(false),
  ];
  for (const text of all) {
    expect(text).toMatch(/^[A-Z].{9,}\.$/);
    expect(text).not.toMatch(/undefined|  |\b(WebRTC|STUN|TURN|ICE|SDP|peer|epoch|lease|token|checkpoint|coordinator|signal\w*)\b/i);
  }
});

it('sends a player back to a code only where the room goes on', () => {
  expect(expired(true, false)).toMatch(/room was closed\. Create a new one/);
  expect(expired(true, true)).toMatch(/Join again/);
  expect(ended({ error: 'missing' })).toBe('The room was closed.');
});

it('leaves the wording to the service where only that knows which limit it was', () => {
  expect(refused({ error: 'busy', message: 'Too many rooms are open from your network. Close one first.' })).toContain('Close one first');
});
