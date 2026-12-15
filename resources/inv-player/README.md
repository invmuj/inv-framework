# inv-player

Everything about the player themselves.

## Look

- The first time an account joins, it gets a random look from ordinary Empire Bay people (citizens, Italians, Irish, Chinatown, Black residents, Sicilians, workers) that **no other player has yet**. Once every one is taken, the least used look. It is kept in `inv_player_profiles` and applied on every join.
- Story characters, police, prisoners, the families' men and Vito/Joe outfits are never handed out.
- Staff: `/model <player> <number | random>` (permission `staff.player`). Numbers: `reference/characters.md`.

## Last position (like ESX)

Saved every minute and on leaving; on the next join you are put back there, facing the same way. The city there isn't loaded yet when you join, so you could drop through it: for about 20 seconds the server asks your game where the ground is under you and lifts you onto it if you are below. `/unstuck` (anyone, every 2 minutes) puts you on the ground where you stand. Where you stand is noted every 3 seconds, and that is what's saved when you leave (by then the game may say 0, 0, 0). Heights under the map or high in the sky are never saved. Right after joining the server checks a few times that the game hasn't put you back at its own spawn. A saved spot under the map is found again from above: you are held still until the city there loads, then put on the ground; if it never loads you go to the nearest of `"safeSpots": [{ "name", "x", "y", "z" }]` in `inv.config.json` (the train station by default). Falling through the map while playing puts you back where you last stood. Positions inside other virtual worlds are not saved. A restart of `inv-player` or `inv-core` never moves people who are already playing. Turn it off with `"rememberPosition": false` in `inv.config.json`.

## Weapons (like ESX's loadout)

The guns you carry, with their ammo and loaded clip, are saved when you leave, every minute and a few seconds after they change (bought, dropped, fired), in `inv_player_weapons`. On the next join you get them back. Until your game has reported its weapons after joining (or 15 seconds), nothing is saved, so an early empty report can't wipe a loadout. Mafia II takes your weapons when you die, and that is saved too. They belong to the account until `inv-characters`.

## Personal menu: M

- **Emotes** (first in the Animations menu): a hand-picked list like `esx_animations`, rebuilt for 1951 (ideas only, no ESX code). Groups: Greetings & gestures, Smoking & reading, Waiting & loitering, Sitting, Work, Tough guy, Attitudes. Each has an id for `/e` (`/e smoke`, `/e wave`, `/e handsup`). Types:
  - `once`: plays and lets go of you after a few seconds.
  - `loop`: holds until you stop it.
  - `scene`: start, hold, and the finishing clip when you press X (smoke, read the paper, lean on a railing).
  - `walk`: an attitude (hands up, hands in pockets, drunk...) until X brings your own walk back.
  - Props in hand while it lasts: cigarette, newspaper, coffee, bottle.
  - Some only make sense somewhere: the menu says "on a bench", "at a desk", "at a phone booth".
  The list is `data/emotes.json`; every clip in it is from the always-loaded archives. Other resources can add groups with `Exports.get("inv-player", "player").registerEmotes(resource, { id, label, emotes })`; they disappear when that resource stops. `getEmotes()`, `playEmote(player, id)`, `stopEmote(player)` are there too.
- **Animations**: 19 groups (smoking, drinking, eating, sitting, leaning, talking, work, bar...), readable names, and **Favourites** you fill yourself. Animations that only play in one place say where. Story-only clips are hidden.
- **Stop animation**, or press **X** at any time.
- **Walk style**, kept between sessions.
- **Outfit colour** (-1 to 7), kept between sessions. Only shown on looks that have other colours: the player outfits (Vito, Joe, Jimmy). Ordinary citizens' looks have none, and the game ignores the colour on them.
- `/e <words>` searches (`/e smoke wall`), `/e <exact clip>` plays it, `/e stop` stops, `/e` opens the list.

No animations in a car. Looping ones hold you until you stop them.

## Data

`data/animations.json` and `data/characters.json` are built by `tools/ambience/build-lists.py`. `inv-ambience` reads them through the `player` export (`lists()`).
