# inv-notifications

Period notification cards from the INV notification mockup (`ui/notify.js`, `ui/notify.css`): dark paper card, gold frame, typewriter text, coloured edge per type, a banknote for money, repeats merged into ×2, ×3. INV changes to the mockup: text is escaped before colour codes are applied (player names are safe), the title is plain text, sounds are off by default.

## Use it

```js
const notify = Exports.get("inv-notifications", "notify");

notify.info(player, "Hold ~y~Left Alt~s~ to look around.");
notify.success(player, "Tank's full.", { title: "Gas station" });
notify.money(player, "You collected ~g~$25.00~s~.");
notify.warning(player, "Somebody is leaning on ~h~Freddy's Bar~s~.", { title: "Word on the street", duration: 8000 });
notify.error(player, "The clerk asks for your ~r~pistol permit~s~.");

notify.send(player, text, { type, title, duration, id }); // duration 0 = stays until hide(player, id)
notify.all(text, options);                                   // everyone
notify.near(position, radius, text, options);                // people close by
notify.hide(player, id); notify.clear(player);
notify.config(player, { position, sounds, volume, duration, max });
```

Types: `info`, `success`, `warning`, `error`, `money`. Colour codes: `~r~` red, `~g~` green, `~b~` blue, `~y~` yellow, `~o~` orange, `~p~` purple, `~c~` grey, `~h~` bold, `~s~` reset, `~n~` new line. Positions: `top-right`, `top-left`, `top`, `bottom-right`, `bottom-left`, `bottom`, `middle-right`, `middle-left`.

**Every `core.notify(player, text, seconds, { type, title })` in INV goes through these cards** while this resource runs (`core.setNotifier`); without it, core falls back to the game's HUD line.

Defaults in `inv.config.json`: `"notifications": { "position": "top-right", "sounds": false, "duration": 4500, "max": 5 }`.

## Demo

Staff: `/notifydemo` shows every type, colour codes, a merged repeat and a sticky card that is hidden after 3 seconds. `/notifydemo bottom-left` (or any position) moves your cards there first.
