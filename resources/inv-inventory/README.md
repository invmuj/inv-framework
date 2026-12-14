# inv-inventory

Pockets, stashes, ground drops, usable items, handing things over. Export `inventory`. Players press **I**.

## Panel

Same look as `inv-menu` (`ui/m2.css` is a copy of `inv-menu/ui/style.css`; copy it again when the menu style changes). Pockets on the left, the open stash, trunk or ground drop on the right.

| Key | Does |
|---|---|
| Up / Down, mouse wheel | Choose an item |
| Left / Right | How many (shown as "2 of 3" on the selected row) |
| Enter, click | Use (pockets, usable items) or Put away; Take on the right side |
| P / G / D | Put away / Give to the nearest player / Drop |
| Tab | Switch between pockets and the other side |
| Backspace, Esc, I, right-click | Close |

Fonts: drop `Limelight-Regular.ttf` and `SpecialElite-Regular.ttf` into `ui/fonts/` as for `inv-menu`.

- **Containers** are strings `type:id`: `pocket:<owner>` (owner from `core.ownerOf`, the account until `inv-characters` exists), `stash:<id>`, `drop:<n>`. Every container has slots (distinct items) and a weight limit in grams.
  - Pockets: 12 slots, 5 kg. Stashes: 40 slots, 50 kg by default. Drops: 20 slots, despawn after 15 min (cleared on restart).
- **Items** live in `server/main.js` (`ITEMS`, server-only): period goods (cigarettes, cigars, sandwiches, coffee, whiskey, bandages, lockpicks, newspapers, cards, dice, jewellery, cases of liquor). Food and bandages heal a share of full health.
- **Every change** is one transaction plus a row in `inv_item_log` (from, to, item, count, reason, actor).

| API | |
|---|---|
| `add(container, item, count, { reason, actor })` | `null` on success, else why (`"no free slot"`, `"too heavy"`) |
| `remove(container, item, count, { reason, actor })` | `true` / `false` |
| `move(from, to, item, count, { reason, actor })` | `null` or why |
| `getItems(container)`, `count(container, item)`, `clear(container, { reason })` | |
| `pocketOf(player)`, `canAccess(player, container)`, `isItem(item)`, `items()` | |
| `registerStash(resource, id, { label, slots, maxWeight, canAccess(player), position, range })` | returns `stash:<id>` |
| `registerContainerType(resource, type, { describe(id), canAccess(player, id) })` | for trunks, evidence lockers |
| `registerUsable(resource, item, handler(player, item))` | one item is taken before the handler; return `false` to give it back |
| `openContainer(player, container)` | show a stash/trunk beside the pockets |

Client events (all through `core.onClient`): `open`, `close`, `use {item}`, `give {item, count}` (nearest player within 3 m), `drop {item, count}`, `move {item, count, to: "pocket"|"other"}`. The client never names a container: "other" is whatever the server opened for that player.
