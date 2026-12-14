# inv-core

Accounts, staff groups and permissions, commands, money ledger, logging, scheduler. Export `core` (`Exports.get("inv-core", "core")`); await `core.ready()` before using it.

| Area | API |
|---|---|
| Sessions | `getSession(player)`, `getAccountId(player)`, `getPlayerByAccount(id)`; local events `inv-core:sessionReady (player)`, `inv-core:sessionEnded (player, accountId)` |
| Permissions | `hasPermission(player, "staff.kick")`; groups `user < helper < mod < admin < owner`, wildcards `staff.*`, `*` |
| Commands | `registerCommand(resource, name, { permission, help, args, aliases, handler(player, values, raw) })`; arg types `string`, `int`, `number`, `money`, `player`, `account`, `rest`; `optional`, `choices`. Removed automatically when the resource stops |
| Money | `money.add/remove(owner, account, cents, reason, actor)`, `money.transfer({ from, fromAccount, to, toAccount, cents, reason, actor })`, `money.get/getAll`, `money.format(cents)`, `money.parse("12.50")`. Owners are `type:id` (`character:12`, `org:vinci`); accounts `cash`, `bank`, `dirty`. Every change is one transaction plus a ledger row. Local event `inv-core:balanceChanged (owner, account, cents)` |
| Client requests | `onClient(resource, "res:event", { schema, rateMs, permission }, handler(player, data))`: shape, rate and permission checked first, failures logged as probing. Schema types `int`, `number`, `string` (`maxLength`, `pattern`), `bool`, `enum` (`values`), `array` (`items`, `maxItems`), `object` (`fields`, unknown keys refused); `min`, `max`, `optional` |
| Request/reply | `await request(player, "res:event", payload, timeoutMs)`; the client answers `Events.emitServer("inv-core:reply", { token, data })` |
| Notify | `notify(player, text, seconds)` shows a native game message |
| Owner | `ownerOf(player)` money/pocket owner (`account:<id>` until `inv-characters` sets `setOwnerResolver`) |
| Scheduler | `scheduler.every(resource, name, ms, fn)`, `scheduler.dailyAtGameTime(resource, name, hour, minute, fn)`, `scheduler.cancel(id)` |
| Helpers | `log(resource, message, level)` (`warn`/`error`/`audit` also go to the Discord webhook if set), `rateLimit(player, key, ms)`, `distance(a, b)`, `findPlayer(text)`, `reply(player, text)` |

Staff groups: user < helper (`staff.see`) < mod (`staff.kick`, `staff.teleport`, `staff.scout`, `staff.player`, `staff.announce`) < admin (`staff.*`) < owner (`*`).

Chat commands: `/help`, `/whoami`, `/setgroup`, `/allowlist`, `/kick`, `/ban`, `/unban`.

Server console: `inv setgroup <accountId> <group>`, `inv allow|disallow <accountId>`, `inv unban <accountId>`, `inv players`.

Config (`inv.config.json`): `"allowlist": true` turns the allowlist on (staff always get in); `"nametags": true` shows names and health bars over players (hidden by default); `"discordWebhook"` or env `INV_DISCORD_WEBHOOK` for staff logs.

## Third eye (targeting, like ox_target)

Hold **Left Alt**: an eye appears in the middle of the screen, the camera stays free, punching and shooting are off. Look at a player, car, NPC, prop or a registered spot: the eye turns gold and the options show. **Left click** gives you a cursor to click one. Let go of Alt, Esc or right click closes it.

The client only says what the crosshair is on (type and network id, or the hit point). The server finds the real entity, checks distance from **its own** positions, permissions and `canInteract`, offers the options, and checks everything again when you click.

```js
const core = Exports.get("inv-core", "core");

core.target.add("inv-vehicles", {
    name: "inv-vehicles:trunk",          // must start with your resource name
    kinds: ["vehicle"],                  // player | vehicle | npc | prop
    label: "Open trunk",
    distance: 2.5,                       // metres from the player, default 2.5
    permission: "staff.see",             // optional
    canInteract: (player, target) => true, // optional
    onSelect(player, target) { /* target: { kind, id, entity, position, label } */ },
});

core.target.addPoint("inv-vehicles", {   // a spot in the world: a pump, a counter, a door
    name: "inv-vehicles:pump-hunters-point",
    position: { x: 0, y: 0, z: 0 },
    radius: 1.5,                         // how close the crosshair must land
    label: "Pump",
    options: [{ name: "inv-vehicles:fill", label: "Fill up", distance: 3, onSelect(player, target) {} }],
});
```

Options and points are removed when their resource stops. Built in, for staff: **Who is this?** on players and **Car details** on cars.

## Licences

Papers a money owner holds (an account today, a character once `inv-characters` exists): `firearms` (Pistol permit, Sullivan Law), `hunting`, `driving`. Staff: `/license <player> give|take|list [type]` (permission `staff.license`, admins and up). Later the police issue them.

```js
core.licenses.hasCached(player, "firearms"); // online players, synchronous
await core.licenses.has(owner, "firearms");
await core.licenses.grant(owner, "firearms", actor); // revoke, list, types()
Events.on("inv-core:licenseChanged", (owner, type, has) => {});
```

## Hitboxes and `/boxes`

`core.hitbox.add(resource, { name, label, position, size, heading, maxRange, throwRange, virtualWorld, onHit(player, { kind, weaponId, damage, distance, point }) })`: an invisible box that bullets (`playerWeaponFire`, a line from the shooter) and thrown weapons (`playerWeaponThrow`, thrown towards a box within range) hit. Damage follows the weapon's own falloff (`Weapon.getBaseDamage`). The server can't see walls: hits count only within range.

Staff: `/boxes` draws every hitbox (red) and third-eye spot (gold) within 80 m, with its label, on your screen only. M2O has no 3D line drawing, so the client projects each box's corners through the camera (`Camera.worldToScreen`) and draws the edges on a see-through page. `/boxes` again hides them.
