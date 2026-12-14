# inv-admin

Staff commands (ESX admin set, M2O edition). Every use is audit-logged by `inv-core`.

| Permission | Commands |
|---|---|
| `staff.teleport` (mod) | `/tp x y z`, `/tpm` (map waypoint, ground found by the client's raycast), `/goto <player>`, `/bring <player>` |
| `staff.see` (helper) | `/coords`, `/players` |
| `staff.player` (mod) | `/heal [player]` (= `/revive`), `/kill <player>`, `/freeze <player>` (toggle), `/setdim <player> <world>` |
| `staff.announce` (mod) | `/announce <text>` |
| `staff.vehicle` (admin) | `/car <model id or name>`, `/dv`, `/fix` |
| `staff.items` (admin) | `/giveitem <player> <item> [count]`, `/takeitem`, `/clearinv <player>`, `/pockets <player>` |
| `staff.money` (admin) | `/givemoney <player> <cash\|bank\|dirty> <amount>`, `/takemoney`, `/balance <player>` |
| `staff.weapons` (admin) | `/giveweapon <player> <id or name> [ammo]`, `/takeweapons <player>`, `/weaponid` |

Not ported: noclip (no M2O support yet), spectate. Weapon names cover the ids verified in this build (melee, grenades, molotov, bazooka); firearm ids still need `/weaponid` in game.
