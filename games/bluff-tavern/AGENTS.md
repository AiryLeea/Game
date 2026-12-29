# Bluff Tavern

Work from this directory. Use Node >= 24.13. Run `npm ci` and `npm run check`. Use `npm run format` for formatting. Never commit data/, dist/, or local credentials.

## Where to make changes

- `src/game/engine.ts` owns deals, turn order, challenges, elimination and the per-seat view. Time is supplied by the caller. Keep this module independent of storage and sockets.
- `src/server/rooms.ts` validates membership and actions, advances overdue turns, and stores versioned JSON in SQLite. Read, change and save synchronously within one process.
- `src/server/websocket.ts` owns subscriptions, timers and heartbeats. Broadcast a separate view for each seat. Disconnecting preserves the seat. Stop scheduling when the room has no connections.
- `src/shared/protocol.ts` defines client messages and snapshots. Never send player keys, elimination thresholds, other hands or unrevealed cards. Validate incoming data at runtime.
- `src/client/network.ts` reconnects using poll. Never replay a move automatically. `assistant.ts` must only use a player snapshot.
- `index.html` and `src/client/ui.js` handle the lobby, hand, controls and reveal sequence. Inline handlers are bound at the end of ui.js. Keep viewport.js and style.css in sync for portrait and landscape.
- `src/client/scene.js` builds the Three.js scene. Follow animal, pose, tableCards and camera for model and animation work. Coordinates are metres, with the table at y=0. Audio is synthesized in audio.ts.

## Checks

Room flow is lobby → play → show → play or end → rematch. An action requires the current seat and version. A reveal lasts 6500 ms. Check forced challenges when only one hand remains. Keep the same six-digit invite and localStorage keys across client updates.

Tests run without an external server. For UI changes, run `npm run dev` and open two isolated browser contexts. Create, join, play, challenge and reload. Check five-card selection at 568×320, 844×390 and 390×844, including rotation and reduced motion. Verify production with `npm run build` then `npm start` after stopping dev.
