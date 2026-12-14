# connectqueue

Join queue, ported from the FiveM ConnectQueue idea. **Not part of INV** (no `inv-` prefix, no INV dependencies).

- Holds `playerConnecting` until a slot is free, showing "You are 3 of 7 in line ... Waiting 01:20".
- Order: priority power (high first), then time in line. Players who drop out get **grace** priority (default 50) for 8 minutes so a crash doesn't send them to the back.
- Keyed on `accountId`. The old Steam-id list is gone on purpose: Steam ids are self-reported in M2O.
- Waits `joinDelaySeconds` after start so other resources settle.
- Config: `queue.config.json` in the server folder (written with defaults on first start). Set `maxPlayers` to the server's max players. `priorityOnly: true` turns it into an allowlist (INV's allowlist in `inv-core` is usually the better place).
- Console: `queue` (list), `queue priority <accountId> <power>`, `queue unpriority <accountId>`, `queue reload`.
- Export `queue`: `list()`, `size()`, `addPriority(accountId, power, seconds?)`, `removePriority(accountId)`.
- Raise the server's `pending-connections` if the line gets longer than its default.
