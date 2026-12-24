# How two drivers meet online

The published game has no server of its own, and the lobby does not add one. What it needs from others is an introduction: two browsers that know the same room code have to find each other once. After that they talk directly.

| Step | Who does it | What they see |
| --- | --- | --- |
| Find each other | [Trystero](https://github.com/dmotz/trystero) (MIT) over public Nostr relays run by volunteers, five at a time | A room name and a handshake they cannot read, and the network address of whoever connects to them |
| Learn the own address as seen from outside | Public STUN servers of Google and Cloudflare, Trystero's default | That address |
| Drive | The two browsers, directly | Each other's network address |
| Keep the room: seats, codes, who owns it | The owner's page ([rooms.ts](../src/lobby/rooms.ts)) | Nothing leaves the two browsers |

No account, no name, and nothing is kept when the room ends. All of this is only loaded and only contacted once a player opens the lobby.

## The room code

Eight characters are quick to guess for somebody who can try as often as they like, and a relay can: Trystero gives it a plain hash of the room's name. So the name and the password are both derived from the code with 600,000 rounds of PBKDF2 ([relay.ts](../src/lobby/relay.ts)). A room is open for as long as somebody sits in it. Whoever has the code can take the free seat, so only give it to the driver you mean.

## When the owner goes

- **Leave room** hands the room to the guest at once. **Close room** ends it for both.
- If the owner's page dies or the line is cut, the guest goes on as the owner after about five seconds. The car is where the owner last confirmed it, and somebody else can join under the same code.
- If only the line between the two breaks, each goes on alone and owns the room. Either can leave and join the other again.

## When it does not work

- **No direct connection.** Some networks give every connection another outside port, or let nothing in at all: mobile networks, offices, hotels, and homes behind a provider's shared address. If both ends are like that, or one of them blocks UDP, the browsers find each other and still cannot connect. The game says so after 15 to 30 seconds. Expect it for one pair of drivers in eight or so (Trystero's document says 10 to 15 % of connections; we have not measured it). A relay for the traffic (TURN) would solve it, and there is no free one that needs no account.
- **No relay answers.** The game says so after ten seconds at most. The addresses are Trystero's and can go stale.
- **The clock is wrong.** The relays only pass on what is less than a minute old. The game compares the device's clock with the date the site's own server sends.

## Relays of our own

`VITE_LOBBY_RELAYS`, set when the game is built, replaces the public relays: `wss://` addresses separated by commas. Any Nostr relay that passes on short-lived events will do. Unset, the default applies. Both drivers need the same build.

Local play (`pnpm lobby`) uses none of this. See [player-hosted lobbies](player-hosted-lobbies.md).
