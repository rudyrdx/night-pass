# Player-hosted lobbies for Night Pass

## Play the two-driver build

The creator of a private room drives and runs **both cars**. The second driver can take over the same room. This is non-contact free driving on City, Mountain or Yard. Both seats use standard power, matching handling and matching gearbox settings. Solo records, scoring, races, replays and practice challenges stay outside the room.

1. With the project's existing dependencies available, run `pnpm lobby`. For a production build use `pnpm lobby:build` followed by `pnpm lobby:preview`.
2. Open [the local game](http://127.0.0.1:5190/?map=city&quality=low) in two visible Chrome windows. Both must use the same running server and the same build. You can add `&cap=30` on a slower machine.
3. Choose **Create room**, then enter the code in **Join room** on the second window. Match the course, handling and gearbox. Only share a room with a trusted driver. A direct peer connection can reveal network addresses.
4. Drive with WASD or the arrow keys. Space applies the handbrake, Enter resets to the grid, C changes the camera, and E/Q shift in manual. Esc opens the room panel. The game keeps running with neutral inputs for the driver in the menu.
5. **Transfer host and leave** waits for a final confirmed state. The remaining driver keeps the room code and can invite a replacement. Ordinary departure or closing a window can recover from an earlier checkpoint. Use **Play solo** or `?lobby=0` for the usual game.

The default server listens on loopback. Two machines need the same server and an HTTPS origin both browsers trust. For an existing private LAN setup, set `NP_LOBBY_HOST` to one local private IPv4 address or a DNS name resolving to that address. Set `NP_LOBBY_CERT` and `NP_LOBBY_KEY` to the matching PEM file paths **outside the project** and run `pnpm lobby:preview`. Open that HTTPS hostname on port 5190 on both devices. Keep those variables unset for local tests. The LAN option is for preview of `dist-lobby` only. The development server stays local.

The [coordinator](../tools/lobby/coordinator.ts) holds invitations, connection descriptions and leases in memory. Leave that process running even if the owner leaves. Closing it loses all rooms. The [direct connection](../src/lobby/peer.ts) uses WebRTC data channels with no configured STUN or TURN service. Some networks cannot connect directly. There is no public matchmaking service, identity verification, cheat protection or relay. The ordinary static Pages deployment remains solo.

## What the running code does

- [Play loop](../src/lobby/play.ts) advances a 120 Hz fixed clock independently of the frame cap on the same browser thread. A stalled main thread can still lose time. Hidden pages stop renewing their leases. Keep both windows visible. The owner has no network delay on its own controls.
- [Input playout](../src/lobby/commands.ts) starts with eight commands buffered. At 30 Hz the guest sends up to twelve numbered controls on an unordered channel. Reset and shift edges get an extra reliable copy with the same number. Late duplicates cannot fire twice. A short gap holds the last continuous input, then fades it and waits for a refill. No missing shift or reset is invented.
- [Prediction](../src/lobby/drive.ts) runs the guest's own controls immediately. On receipt of a host checkpoint it restores the confirmed car and replays outstanding inputs without replaying effects. At 96 outstanding commands it waits for progress. Small position corrections decay visually. Large discontinuities snap. This uses the command and replay idea from [Valve's published paper](https://web.cs.wpi.edu/~claypool/courses/4513-B03/papers/games/bernier.pdf). It includes no CS:GO implementation or hit rewind.
- [Presentation](../src/lobby/interpolation.ts) buffers two 30 Hz owner poses, blends positions and orientations and extends translation by at most 50 ms. It hides an owner pose after 500 ms without an update. The owner already has both simulated cars. The [opponent model](../src/lobby/opponent.ts) has steering and brake cues. The two cars can pass through one another. Where they come close the other one [thins out](../src/lobby/overlap.ts) to a faintly lit ghost, and nothing of it is drawn inside the player's own cabin or over the bonnet.
- [Packets](../src/lobby/packets.ts) carry a protocol version, pairing epoch and sequence or tick. The owner sends a 64-byte pose at 30 Hz and a 2,076-byte [vehicle checkpoint](../src/sim/checkpoint.ts) at 10 Hz, plus extra confirmations for resets and handoff. That is roughly 22.7 kB/s outgoing payload before extras or transport costs. An input bundle is at most 408 bytes. Checkpoints include steering, shift, tyre and drift history needed by the next tick. If the guest's car cannot be copied, the owner skips that confirmation and keeps driving. After one second without a copy the guest's car goes back to the grid. The room stays open.
- [Ownership](../src/lobby/room.ts) changes only through the coordinator. During explicit transfer the host freezes and requests a receipt for the last reliable tick. Failure to receive it within 2.5 seconds lets the host continue. The guest waits for promotion or a newer host checkpoint. The coordinator also requires a recently renewed guest lease. On unexpected loss, the six-second owner lease can expire. A ready guest can then restore its last confirmed car, discard speculative input and become the owner under a new epoch. The departing car disappears. Losing the coordinator or failing to confirm a recovery copy can end the room.

## Reproduce the checks

Run one workload at a time. The browser tests use the installed Chrome with temporary profiles. The synthetic tests use Node.

| Command | Evidence |
| --- | --- |
| `pnpm test --maxWorkers=1 src/lobby src/sim/checkpoint tools/lobby tools/performance` | Packets, playout, presentation, handoff, coordinator, checkpoint and performance rules |
| `pnpm lobby:recovery` | Restore real checkpoints across maps, power levels and handling modes, then compare later ticks and events |
| `pnpm lobby:conditions` | Deterministic short latency, jitter, loss and burst cases. Reliable traffic is delayed in order. This excludes congestion and retransmit timing |
| `pnpm lobby:build` then `pnpm lobby:playtest` | Two Chrome contexts with a real coordinator and WebRTC. Movement, reset, explicit handoff, rejoin and departure |
| `pnpm lobby:playtest --expiry --map=mountain` | Interrupt the owner's HTTP path and verify takeover and the old owner's return |
| `pnpm lobby:playtest --close --map=yard` | Remove the owner's page without a clean leave, then join a replacement |
| [Performance checks](performance-checks.md) | Repeated City replay and paired driving on matched hardware |

Inspect `window.__ui.stats()` for role, pairing, tick, acknowledgement, outstanding commands, missing inputs, corrections, skipped sends, application bytes and dropped time. The room code is private. Redact it before sharing logs. Two contexts on one machine only validate a loopback path. A two-device LAN test and a real internet trial remain separate work.

---

## Original design and future scope

The following design review describes [d2e4b297](https://github.com/rudyrdx/night-pass/tree/d2e4b297a9b3076b17cdc11905948a2e2d6a165e) and possible extensions beyond the playtest. Its original source line numbers refer to that revision. The running prototype uses same-origin HTTP signaling, a single guest and a per-car checkpoint. Public infrastructure, additional seats, race state, a command journal and physical contacts below are proposals.

### Design direction

Start with private invite rooms. The creator's browser runs the authoritative 120 Hz race and drives its own car. Each guest sends commands to the host, predicts their own car and renders other cars from dated poses. A small online coordinator owns membership and the right to host. One guest keeps a recovery copy. Start trials with two browsers and non-contact cars. Increase to four, then eight only after measurements. Player count and physical contact are product decisions.

The hard part is restoring an ongoing drift when a tab disappears. A new host needs a running simulation, accepted inputs and scoring history. Electing a new owner alone cannot recover them. A second constraint is drawing an opponent at arm's length. Today's ghost is a pair of lights that fades nearby.

```text
                      coordinator
              invite, signaling, host lease
                 /          |          \
        owner + driver    guest      standby driver
              |             |             |
              +-- WebRTC ---+             |
              +-- WebRTC + recovery ------+
```

Normal gameplay links form a star. A link can pass through TURN. Either way the host makes gameplay decisions. No all-to-all broadcast between guests. Add optional preconnected standby links only if measured reconnect delay warrants them. For two players the remaining guest can continue alone after recovery.

### Infrastructure choices

* Keep the static client on Pages. The [deployment workflow](../.github/workflows/pages.yml) builds static assets. Run the coordinator separately. One possible provider is a [Durable Object](https://developers.cloudflare.com/durable-objects/) per room with serialized, persisted lease changes. Keep the API vendor-neutral. Losing this service blocks safe succession.
* Use an authenticated WebSocket for join, roster, ready, offers, answers, ICE candidates and ownership. Treat a short code as discovery. Use expiring membership and rejoin tokens, throttle guesses, bind each peer to its seat, reject conflicting host claims, and keep TURN service keys off the client. Provide [short-lived TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/). [Direct paths can fail](https://webrtc.org/getting-started/turn-server). Track relay usage and cost. Explain direct peer IP exposure before joining and consider relay-only rooms for privacy.
* [PeerJS](https://peerjs.com/client/getting-started) can reduce signaling work. [Trystero](https://trystero.dev/docs/scaling/) starts with mesh and offers multihop forwarding. Neither eliminates the need to restore state and decide authority. A server-run [Colyseus room](https://docs.colyseus.io/room) is an alternative for competitive play. A player host can fabricate outcomes, so keep this design for trusted sessions and separate its records from competitive results.

## From the current code to a room

The review inventoried 549 tracked source, script, page, stylesheet and workflow files at the base revision, including 293 under src. A text scan covered imports, scheduling, storage, simulation and network APIs. The paths below were traced for behavior. This is not a line-by-line audit of every tool, asset or shader. No existing browser multiplayer transport surfaced. [core/net](../src/core/net.ts) is an asset loader.

| Area | Existing behavior and integration consequence |
|---|---|
| [Boot](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/main.ts#L172-L221), [map selection](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/main.ts#L678-L680), assets and preview | Boot can fall back and map switching navigates away. After loading, require matching actual track, build, protocol, physics, rule versions and real modules before ready. Pin map per round. Plan handoff before navigation. Exclude demo playback and stand-ins. |
| [Mountain](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/track/index.ts#L41-L66), [city](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/track-city/index.ts#L33-L59), [yard](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/track-yard/index.ts#L86-L118) | Mountain's track ID is night-pass. Default seeds are 7, 11 and 23 respectively. Send resolved seed and wetness. Share immutable course data. Use world coordinates for proximity, especially on overlapping roads and in the yard. |
| [Input](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/input/index.ts#L919-L972), [recording](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/recording.ts#L44-L145), UI | Copy the reused sampled controls once per tick. Preserve analog vs keyboard, both pedals, steering, handbrake and shift edges. Route ready, pause menu, respawn, assist requests and disconnect separately. Never pause other drivers when opening a menu. |
| [Clock](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/loop.ts#L4-L28), [frame loop](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/index.ts#L565-L624), [visibility](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/index.ts#L1120-L1145) | The existing loop follows animation frames, drops time past 100 ms and pauses on hide. Run room ticks independently of camera, focus and rendering. A worker can isolate work but cannot guarantee progress in a frozen browser. Monitor completed ticks. |
| [Vehicle API](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/core/types.ts#L413-L437), [integration](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/vehicle.ts#L646-L691) | One mutable state per car. Advance one simulation per driver, in stable seat order, four substeps each. Drain events once. Copy history rather than retaining references. Separate host authority from the local driver's view. |
| [Game step](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/index.ts#L684-L745), [lap timer](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/timing.ts#L86-L149), [scoring](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/drift.ts#L56-L172) | Preserve step order for inputs, ignition, impacts, timer, progress and scoring. The practice branch differs. The timer interpolates line crossing inside the tick. Use authoritative steps for results. The fast stepSim helper clears events, so it is insufficient as a room runner. |
| [Practice](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/practice.ts#L87-L216), [respawn](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/index.ts#L851-L885), [records](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/records.ts#L12-L41) | Preserve per-driver marks and bend state. Replace personal-best-dependent respawns with agreed room rules. Increment a discontinuity ID on respawn. Compute version probes before racing because they move the car. Include drive, power, assists, transmission and SCORE_RULES. Keep solo storage private. |
| [Camera](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/camera/index.ts#L394-L416), [cabin](../src/car/index.ts), [ghost](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/ghost/index.ts#L140-L169) | Keep the driver's own gaze and dashboard. Add a pooled opponent exterior with wheels, tail lamps and a mirror representation. Do not bind opponents to the best-lap toggle or its close-range fade. |
| [Renderer](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/render/index.ts#L258-L346), [motion](../src/render/velocity.ts), road, lighting, reflections, post, worlds and weather | Prewarm opponent materials, reset previous transforms on teleports and reuse, and bound dynamic lights. Keep scenery, exposure, glass, particles and detail settings local. Measure close packs separately. |
| [Audio](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/audio/mix.ts#L245-L280), music, UI and tools | Keep listener, music, rumble and HUD local. Prioritize nearby remote engine sounds from compact cues. Suppress repeated effects on replay. Extend handling and browser harnesses separately. Offline tools and recorded films are not networking tests. |

## Prediction and the three kinds of state

Follow [Bernier's Valve paper](https://web.cs.wpi.edu/~claypool/courses/4513-B03/papers/games/bernier.pdf) for command acknowledgement and replay. The historical CS:GO mirror is unofficial. No proprietary implementation is needed.

1. **Inputs.** Map a client's monotonically numbered commands onto the host's tick timeline using periodic clock samples and bounded lead. Bundle four 120 Hz commands at 30 Hz as a first experiment, with overlapping recent commands. Validate seat, epoch, range and time window. Consume each edge once. After a small missing-input window decay steering and throttle to safe neutral, clear shifts immediately, and record which fallback was applied. Ignore late commands for already resolved ticks in the first prototype. Acknowledge the last contiguous resolved sequence including gaps explicitly resolved by the host.
2. **Presentation snapshots.** Include room epoch, host tick, sequence, discontinuity, seat, position, orientation, linear and angular velocity and visible cues. Keep only fresh samples. Interpolate remote position with velocity-aware Hermite and orientation with quaternion slerp. Test a small adaptive buffer, bound extrapolation and freeze stale peers. Flush on respawn. [Snapshot interpolation](https://gafferongames.com/post/snapshot_interpolation/) trades jitter for age. At 90 km/h a car travels 2.5 m in 100 ms. That is distance travelled, not necessarily positional error.
3. **Restartable state.** Predict local input immediately. Compare with the authoritative state at the same tick, then restore a sufficient per-driver correction and replay unacknowledged commands. Smooth the drawn discrepancy separately. The observer pose cannot support this. A migration checkpoint additionally needs every seat and the shared race. Budget correction bytes separately until the smallest sufficient state is proven.

Use [unordered data channels](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/createDataChannel) with maxRetransmits set to zero for replaceable poses and redundant inputs. Use ordered reliable delivery for roster changes, confirmed events, resets and checkpoint chunks. Do not assume ordering between channels. Bound [message size and backlog](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels), watch bufferedAmount, skip stale unsent poses and defer checkpoint bulk when congested. Channels share a path. Persist enough reliable state to resync a late join even after the old connection disappears.

### Collision boundary

Valve-style rewind can answer a read-only historical question. A car impact changes both trajectories. Start with non-contact tandem sessions. If enabled later, resolve contacts for both bodies on the same authoritative substep with stable pair ordering. Existing [barriers](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/vehicle.ts#L1240-L1270) do not solve car pairs. Never use a delayed ghost as a collider. Full rollback must also restore all affected bodies and events. [Psyonix's vehicle networking talk](https://media.gdcvault.com/gdc2018/presentations/Cone_Jared_It_Is_Rocket.pdf#page=134) and [Unity's frozen collider example](https://docs.unity.cn/Packages/com.unity.netcode@1.5/manual/prediction-details.html) explain why. At 200 ms, replaying 24 ticks costs 96 substeps per car, 768 across eight, before jitter and contact work.

## Transfer the race as well as the lobby

[Host election and state migration](https://docs.unity.com/en-us/mps-sdk/session-host-migration) are distinct. Keep the invite stable. Use a monotonically increasing authority generation (epoch) plus a short renewable lease. Coordinator state includes room ID, epoch, host, roster version, expiry and last durable recovery watermark. Clients accept state only from the coordinator-designated host for the current epoch and stop accepting it when the lease cannot be confirmed. Do not elect by local timeout alone.

### Checkpoint contract

At the end of a completed tick after event consumption, copy an immutable, versioned snapshot. Transfer chunks with an integrity check and an ordered log of accepted commands, substitutions and authoritative events after that tick. A standby acknowledges only complete, validated snapshots and a contiguous log. Retain the previous good snapshot until replacement succeeds. Include at least the following and prove sufficiency by round-trip tests.

| State | Required examples |
|---|---|
| Room | Build and map identity, rules, epoch, tick, roster, seat generations, disconnect policy, count-down, pending actions, last resolved command per seat and last committed event IDs |
| [Chassis and wheels](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/vehicle.ts#L145-L332) | Body pose, linear and angular motion, wheel speeds, tyre relaxation state, hub travel and speed, loads, surface hints, ABS/traction filters, contact and cooldown state |
| [Drivetrain](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/drivetrain.ts#L62-L80), [steering](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/steering.ts#L27-L55), [Arcade](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/arcade.ts#L213-L254) | Clutch and shift phase, automatic hold, differential inputs, filtered pedals, held-key and recent-handbrake timers, yaw history, slide sign, blend, latch, swap, edge and recovery timers |
| Race and practice | Ignition, validity, unwrapped progress, previous track position, splits and trace, last mark, bend timers and cooldowns, active slide history, fractional unbanked points, chain, furthest credited distance, wall cooldown and lap totals |

Use explicit encodings for sentinel values such as infinite cooldowns. Do not serialize the entire game or copy browser resources. [Reset](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/sim/vehicle.ts#L436-L518) reconstructs a settled car. [The pose recorder](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/recording.ts#L148-L196) stores a path. Neither can continue a mid-drift shift. The [end hash](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/maths.ts#L39-L65) observes only part of the state and [demo playback](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/demo-laps/index.ts#L1-L14) documents cross-browser divergence. Use full checkpoints to limit drift and verify subsequent ticks after restore across supported engines.

### Failure sequence

1. Select a compatible, responsive standby with measured headroom and a current acknowledged checkpoint. Track checkpoint age independently of ping. Do not promise failover until a standby is ready.
2. **Planned leave.** Freeze at tick T, drain accepted commands through T, send final state, require standby confirmation, then atomically replace the lease and increment epoch. Resume at T+1. A hidden page may [freeze or disappear](https://developer.chrome.com/docs/web-platform/page-lifecycle-api), so handle interrupted handoff like a crash.
3. **Crash or frozen host.** Pause clients. Once the lease expires, the coordinator grants one new epoch to a qualified standby. Restore the latest complete checkpoint and replay only a contiguous verified tail through tick K. Announce K, redraw from a full baseline, resend unresolved inputs within the allowed window and resume on a shared countdown. Reject stale packets, including those from a returning old host.
4. **Finality.** Use stable round, seat generation, tick and ordinal as logical event IDs across epochs. Keep results provisional until replicated. Never emit audio, achievements or saves twice. If a banked score or finish was already committed, require a checkpoint or tail covering it. If that proof is missing, pause or restart explicitly. Do not silently roll back a confirmed finish.
5. **Connection failure.** A single guest losing a path can [restart ICE](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/restartIce). It cannot replace a healthy host. Without a coordinator or compatible recovery data, stop authoritative progress. Show recovery status, retry or offer an explicit fresh round. Single-standby loss can still interrupt play.

## Cost evidence and limits

Run `node --import tsx tools/sim/lobby-cost.mjs` with the existing dependencies. [Probe source](../tools/sim/lobby-cost.mjs). Standard output is raw JSON, diagnostics go to standard error.

One Node 24.16.0 process on an i7-1355U advanced independent Arcade cars sequentially on the same City track. Each started at 20 m/s, three metres apart, with a brief steering and handbrake input under throttle. Each reached 45–46° and registered impacts on two ticks. This deliberately includes barrier work. Each group tick includes input assignment, vehicle steps, event draining, timer and progress updates, drift scoring and peak angle sampling. No window, GPU, network, car contacts, checkpoint copies, full game listeners or other room services.

One warm-up of four cars, then 1, 2, 4, 8, 8, 4, 2, 1. Each trial ran 360 ticks with a 25 ms pause every 12 ticks outside measurement. Pooled nearest-rank elapsed milliseconds per **whole group tick**, 720 samples per row. The probe checks finite end state and matching per-seat end hashes across repeats.

| Cars | Median | p95 | p99 | Max |
|---:|---:|---:|---:|---:|
| 1 | 0.034 | 0.134 | 0.221 | 2.336 |
| 2 | 0.061 | 0.187 | 0.341 | 1.140 |
| 4 | 0.121 | 0.263 | 0.438 | 1.738 |
| 8 | 0.244 | 0.477 | 0.639 | 1.110 |

No measured group tick exceeded 8.33 ms. This is a short elapsed-time sample with timer overhead, scheduling noise, JIT and possible garbage collection. It does not establish capacity, sustained thermal behavior, frame rate, or cross-browser determinism. The current game would still have to render the pack and meet network deadlines.

### Payload sensitivity, calculated only

For N drivers including the host, S bytes per car, F updates per second and one bundled update per guest, outbound pose payload is 8 × S × N × F × (N−1) bits/s. At 100 bytes and 30 Hz, the host sends 0.048, 0.288, 1.344 and 5.760 Mbit/s for 2, 4, 8 and 16 cars. A star uses N−1 active links but full broadcast still grows quadratically at the host. At eight cars the 800-byte payload precedes all framing. Budget and test chunking rather than assuming a large update fits one packet.

For sensitivity only, an entire 32 KiB room checkpoint sent twice per second to one standby adds 0.524 Mbit/s. At 20 Hz, even a 1 KiB private correction per guest adds 1.147 Mbit/s for seven guests. Neither size has been measured. Add input traffic, the recovery log, signaling, retransmits, transport overhead and relay accounting. Measure serialized sizes and actual bytes via [getStats](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/getStats) plus application counters. A separate [ghost history](https://github.com/rudyrdx/night-pass/blob/d2e4b297a9b3076b17cdc11905948a2e2d6a165e/src/game/recording.ts#L148-L155) would allocate 720,000 bytes per driver before replay data. Keep only bounded history online.

## Validation order before implementation decisions

1. **Recovery first.** Compare uninterrupted vs restored state every tick after a checkpoint during a shift, handbrake, left/right swap, impact, finish with an unbanked chain and yard respawn. Include old assists, different browsers and both drive modes. Verify exact duplicate suppression and define tolerances before accepting cross-engine drift.
2. **Two drivers.** Compare local and networked versions with identical inputs. Test direct and forced TURN separately. Record input age, RTT, jitter, abandoned poses, longest queue, correction distance and angle, event counts, bytes and missed ticks. Try 0/50/100/200 ms RTT, 0/20 ms jitter and 0/1/5% loss in short independent runs. Reorder and duplicate shifts. These are proposed conditions, not results.
3. **Failure drills.** Transfer during an ongoing slide, freeze the owner, interrupt a checkpoint, lose a guest, lose the standby, partition the coordinator and reintroduce the stale owner. Require one active epoch, no double awards and explicit handling of gaps. Measure detection, reconnect, rewind depth and total interruption separately.
4. **Rendering and scale.** Use one visible client and lightweight peers on other hardware. Compare solo, two, four and then eight with the same track, camera and settings. Measure frame p50/p95/p99, game and render CPU, GPU passes and host tick backlog in both open road and close tandem. Stop escalation on persistent missed ticks, growing queues, throttling or UI stalls. Do not infer driving feel from timing. Ask both drivers about delay and corrections.
5. **Decide contact policy.** Evaluate tandem without collisions first. If impact gameplay matters, estimate joint replay and migration cost again with actual contacts. Keep single-player playback, records and handling regression tests separate.
