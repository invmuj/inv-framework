# inv-ambience

Life in the streets while M2O has no ambient pedestrians or traffic: NPC scenes and parked cars that staff place in game. They are saved in the database and spawned only near players.

## Editor: `/ambience` (permission `staff.ambience`, admins and up)

- **New NPC here**: placed where you stand, facing your way. Then pick its character (hover previews it live), animation (hover plays it on you), walk style, hours, invincible (off by default), frozen and name tag.
- **New parked car here**: a car that suits the zone appears under you with you at the wheel. Drive it into place and pick **Move here**. **Park this car here** (sitting in a car) makes your car the parked car. Pick the model (suggestions for the zone come first, hover previews it), or tick **Random car for the zone**, and whether it's locked.
- **Zones**: **New zone here** draws a circle around you; give it a type and radius. The smallest zone around a spot wins; outside every zone counts as Residential.
- **Nearby** lists everything within 60 m; **All NPCs / All parked cars** list everything.
- `/ambience name <text>` renames what you are editing. `/ambience anim <words>` searches animations. `/ambience reload` reloads from the database.
- **Show every NPC (ignore hours)** makes every NPC appear while you work.

Every change saves within half a second.

## How it behaves

- NPCs appear within 120 m of a player and inside their hours, nearest first, at most 16 at once. The NPC you are editing always shows.
- Parked cars are always out (at most 200). The engine only streams them to players nearby, and every spawn or destroy prints a `Vehicle spawned/destroyed` debug line in the console, so they aren't recycled by distance. An unlocked car that gets driven off is left to the driver and removed two minutes after everyone has gone; a new one is parked in its place. A parked car is never destroyed, locked or given a new model while someone sits in it or stands right at it (that left players stuck once they got out); changes wait until it's empty. A parked car that sinks into the ground is put back on its spot.
- Only the normal world (virtual world 0).

## Limits in M2O 1.8.2

NPCs can't walk or play animations yet. The chosen animation and walk style are saved and put in the NPC's state bag (`inv:anim`, `inv:animLoop`, `inv:walkStyle`). The resource applies them as soon as the engine offers `npc.playAnim` / `npc.setAnimStyle`.

Character and car numbers come from the catalog order in the M2O build: check the look in game before relying on a name.

## Data

`data/vehicles.json` is built by `tools/ambience/build-lists.py` from the game's archives; animations and characters come from `inv-player` (its `lists()` export). Readable versions are in `reference/`. They stay on the server.

## Zones and cars

| Zone type | For | Cars (more of the first) |
|---|---|---|
| Wealthy | Hill Wood, Highbrook, Uptown | luxury, some middle |
| Downtown & shops | Midtown, the centre | middle, some luxury and taxis |
| Residential | Little Italy, Kingston, Greenfield, Oakwood | middle and cheap |
| Working class | Hunters Point, Southport, Dipton | cheap, a few middle, pickups, hot rods |
| Chinatown | Chinatown | cheap, middle, pickups and vans |
| Industrial & docks | Port, Oyster Bay, Millville | trucks, vans, cheap |
| Outskirts & country | Riverside, Sand Island, country roads | cheap, pickups, hot rods |

Tiers (`CAR_TIERS` in `server/main.js`): **luxury** Lassiter 69 and 75, Jefferson Futura, Quicksilver Windsor, ISW 508, Smith Thunderbolt (`smith_stingray`), Ascot Bailey S200. **Middle** Smith Mainline and 200, Shubert Frigate and Beverly, Jefferson Provincial, Potomac Indian, Ulver Newyorker, Smith Wagon, Houston Wasp, Walter Coupe. **Cheap** Shubert 38 and 34, Smith Coupe, Smith V8, Walker Rocket, Berkley Kingfisher. Police, military, buses, wrecks and DLC cars are never picked at random; choose them by hand.
