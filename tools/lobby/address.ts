/**
 * Where the lobby's service answers, for a build: what VITE_LOBBY_URL says, without a slash at its end. Unset or empty
 * gives ''. Anything the published game could not use ends the build: better no new version than a broken way in.
 */
export function lobbyAddress(given: string | undefined): string {
  const text = given?.trim();
  if (!text) return '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('VITE_LOBBY_URL is not a web address. It looks like https://name.account.workers.dev');
  }
  // A page that came over https may not call plain http, except on the same machine.
  const here = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(here && url.protocol === 'http:')) throw new Error('VITE_LOBBY_URL has to start with https://');
  if (url.username || url.password || url.search || url.hash) throw new Error('VITE_LOBBY_URL is an address only: no name, password, ? or #');
  return url.origin + url.pathname.replace(/\/+$/, '');
}
