# Client ↔ server protocol

The socket contract is defined once in `shared/types/socket-events.ts` and both
sides are typed against it. This document covers the parts that are not obvious
from the types: correlation, encoding, and resync.

## Handshake

Every connection sends `auth: { token?, protocolVersion }`. The server rejects a
socket whose `protocolVersion` differs from `PROTOCOL_VERSION`
(`shared/transport/protocol.ts`) with `protocol-mismatch:<server version>`. The
client recognises that prefix, stops reconnecting and asks the player to reload.

The point is deploy safety: assets are ETag-cached, so an old bundle can keep
running against a new server. Without this check the first symptom is an
`undefined` field somewhere deep in the game.

## Requests carry no identity

Gameplay requests carry only what the action needs (`cardId`, `melds`, ...) plus
a `requestId`. The room and the player are derived from the authenticated socket
(`server/src/game/handlers/game-context.ts`), so a stale `roomId` in
localStorage cannot aim an action at a table the player is not sitting at.

## Every action is acknowledged

Each gameplay emit expects exactly one `ActionAck`:

```ts
{ requestId, ok: true, version }            // applied; version is the new state version
{ requestId, ok: false, code, message }     // rejected; code is an ErrorCode
```

The client tracks the outstanding `requestId` (`client/lib/action-state.ts`) and
releases its input lock only for that ack. It never infers success from a later
state broadcast — a state version matching says nothing about _which_ move was
applied.

A five-second watchdog remains, but only for transport failures: if no ack and
no snapshot arrive, the client switches to `resyncing` and asks for a snapshot.
The watchdog reports `ACK_TIMEOUT`, not a generic message.

### Offline intents

If the socket is down but the player is seated, one action is held rather than
dropped. On reconnect (after `ROOM_JOINED`, when the server knows who the caller
is again) it is sent with its **original** `requestId`, so the server can see it
is a retry.

The server remembers recent outcomes per player (`ActionDedupe`, 30s, 32 ids)
and answers a repeat with the stored ack instead of running the handler again —
a replayed discard would otherwise remove a second card. `reorderHand` is
excluded: it is idempotent and deliberate spam.

A held intent expires after 15s and reports `ACK_TIMEOUT`.

### Ordering

An ack that succeeds carries the state `version` the action produced. The client
will not apply a snapshot older than that, and if the promised snapshot never
arrives within 2s it resyncs. `version` is a watermark, not a success signal —
acks decide success.

Clients that send no ack callback (older bundles) still receive the legacy
`ERROR` event, so a deploy window does not break them.

## State delivery

Three events carry state:

| Event               | When                                       | Payload                                   |
| ------------------- | ------------------------------------------ | ----------------------------------------- |
| `GAME_STATE_UPDATE` | turn boundaries, round transitions         | public state (no hand)                    |
| `GAME_STATE_DELTA`  | mid-turn steps that do not change the turn | shared scalars + every changed player     |
| `MY_HAND_UPDATE`    | that player's hand changed                 | private hand only                         |
| `GAME_SYNC`         | join / reconnect / resync / `getGameState` | public state **and** private hand, atomic |
| `TURN_DEADLINE`     | the current player acted mid-turn          | restarted deadline + server clock         |

The private hand is never part of the public broadcast. `GAME_SYNC` exists so a
client that just joined gets both slices from one server tick; it is also the
resync answer.

`GAME_STATE_UPDATE` and `GAME_STATE_DELTA` are emitted **encoded** (see below).
`GAME_SYNC.state` is encoded too; `GAME_SYNC.hand` is plain.

## Wire encoding

`shared/transport/wire.ts` turns a snapshot into:

- melds as `string[][]` of card ids,
- the private hand as an id list,
- plus `cards: CardData[]`, a dictionary of definitions.

Card definitions are immutable for the life of a game, so the dictionary is
**cumulative**: a normal broadcast only carries cards the room has not been sent
yet, and repeated broadcasts carry none. A `full: true` payload (a sync)
replaces the client's dictionary instead.

Avatars are sent only when the room's roster changed; the client caches them by
player id.

Decoding is strict. An unknown card id means the client's dictionary drifted
(a payload was missed); it emits `sync_required` rather than rendering a blank
card, and the game layer asks for a fresh `GAME_SYNC`.

## Reconnect

`REJOIN_ROOM` replies with `ROOM_JOINED` and one private `GAME_SYNC`. There is no
room-wide state broadcast on rejoin and no follow-up `getGameState` from the
client — those were three payloads for one reconnect.

`getGameState` carries a diagnostic `reason` (`reconnect`, `decode-drift`,
`timeout`, `unknown`). It never changes behaviour; it only separates routine
resyncs from decode drift in `/metrics`.

## Turn deadline

The turn controller arms the timer _before_ the state broadcast and publishes
`turnDeadline` (epoch ms) plus `serverTime`. The client computes
`deadline - (now + (serverTime - receivedAt))`, so a device with a wrong clock
still counts down correctly. Bots and AI-controlled seats publish no deadline.

The deadline measures **inactivity, not elapsed turn time**. Every accepted
inbound event from the current player restarts it — draws and melds, but also a
hand reorder, a chat line or a move the rules reject. Those actions carry no
state change, so they are answered with `TURN_DEADLINE`
(`{ turnDeadline, serverTime }`) instead of a full `GAME_STATE_UPDATE`; the
restarted deadline counts against a player only when they stop interacting
entirely.

## Metrics

`GET /metrics` includes a `protocol` block:

- `broadcasts[event] = { count, bytes }`
- `ackFailures[code]`
- `resyncs[reason]`
- `syncRequired` — increments only on `decode-drift`; a non-zero value means a
  client's card dictionary fell out of step (a wire-encoding bug, or a missed
  payload)
- `ackReplays` — actions answered from the dedupe window

## Versioning

`GameStateUpdate.version` is required and monotonic. Clients ignore payloads
older than the last one they applied. It is _not_ used to decide whether an
action succeeded; acks do that.
