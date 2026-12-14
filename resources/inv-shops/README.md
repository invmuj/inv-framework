# inv-shops

Mafia II's own shops: the gas station, bars, diners, Giuseppe's, the gun shops, the clothes shops. The game shows its menu and hands over what was bought; M2O leaves charging to the server (`playerShopBuy`). `inv-shops` takes the price from the player's INV cash, with a ledger line ("Gas station: slot 1").

The native menu only allows what the native money counter covers. `inv-core` keeps that counter equal to the player's INV cash (set on join and after every cash change; `"nativeCash": false` in `inv.config.json` turns it off).

## Prices

`data/shops.json` overrides prices and availability per shop slot (`Shop.setItem`), in dollars:

```json
{ "shops": { "Gas station": { "0": { "price": 0.27 }, "2": { "enabled": false } } } }
```

The shop name is the one the server log prints. Every first purchase of a slot is logged ("'Gas station' bought slot 1: ... $3.75"), so we can learn what each slot is and fill this in. `/shopprices` (staff) reloads the file.

## Rules: who may use a shop (licences)

A shop can be barred to a player: their game turns the clerk's menu away before it appears and shows why (a client `shopOpen` veto), and the server refuses any purchase from it anyway, taking back a weapon the game already handed over and charging nothing.

- **In `shops.json`**: `"rules": { "Gunshop": { "license": "firearms", "message": "The clerk asks for your pistol permit. No permit, no sale." } }`. The legal gun shop asks for a pistol permit (New York's Sullivan Law, 1911). **Harry's gunshop** and **Giuseppe's shop** are the black market: no papers.
- **From other resources** (police: wanted people, families: banned from a front...):

```js
const shops = Exports.get("inv-shops", "shops");
shops.addRule("inv-police", {
    name: "inv-police:wanted",
    shops: ["Gunshop", "Harry's gunshop"],
    check: (player) => (isWanted(player) ? "You're wanted. Nobody will sell to you." : null),
});
shops.refreshAccess(player); // after something check() depends on changes
```

Rules leave with their resource. Licence changes update the player at once.

## Not yet

- Items bought natively go into the game's own inventory, not INV pockets.
- A rule bars a whole shop: someone without a permit can't buy a knife at the legal gun shop either. Per-item rules need per-player prices, which M2O doesn't have (`Shop.setItem` is the same for everyone).
- Paying shop owners (businesses) comes later.
