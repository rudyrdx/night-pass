import { expect, it } from 'vitest';
import { lobbyAddress } from './address';

it('gives nothing without an address, so that such a build has no lobby', () => {
  expect([undefined, '', '  '].map(lobbyAddress)).toEqual(['', '', '']);
});

it('takes a secure address, and a plain one only on this machine', () => {
  expect(lobbyAddress(' https://lobby.example.workers.dev/ ')).toBe('https://lobby.example.workers.dev');
  expect(lobbyAddress('https://example.org/night-pass/lobby//')).toBe('https://example.org/night-pass/lobby');
  expect(lobbyAddress('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
  expect(lobbyAddress('http://localhost:8787/')).toBe('http://localhost:8787');
  for (const bad of ['http://example.org', 'http://127.0.0.1.example.org', 'ws://localhost:1', 'lobby.example.org', 'javascript:alert(1)',
    'https://a:b@example.org', 'https://example.org/?room=1', 'https://example.org/#x']) {
    expect(() => lobbyAddress(bad), bad).toThrow('VITE_LOBBY_URL');
  }
});
