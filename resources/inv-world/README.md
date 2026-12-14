# inv-world

Empire Bay's clock and weather (replaces a FiveM vSync-style script), blackout, and a places helper. Export `world`.

## Weather and time

- Conditions: `clear`, `foggy`, `rainy`, `storm`. Every 30 real minutes the next one is picked from summer-1951 weights (mostly clear, fog more likely 05-09, storms rare); `storm` is rain templates at full rain.
- Each condition maps to the game's summer templates per part of the day (`DT_RTR<kind>_day_<slot>`, Joe's Adventures free-ride set); the template is swapped when the clock enters a new slot. `TEMPLATE_SET = "freeride"` uses the three base free-ride templates instead.
- The game clock runs at `timeScale` (default 8: a game day in 3 real hours).
- Nothing is stored: the engine syncs time, weather and lighting to every client (late joiners too). A hot reload picks the current weather and clock back up from the engine; a full server restart starts fresh.

| Command (`staff.world`) | Does |
|---|---|
| `/weather [clear\|foggy\|rainy\|storm]` | Show state, or set the condition |
| `/time <hour> [minute]`, `/morning`, `/noon`, `/evening`, `/night` | Set the clock |
| `/freezetime`, `/freezeweather` | Toggle the clock / weather changes |
| `/timescale <n>` | Game seconds per real second |
| `/blackout` | City-wide blackout |

Local event `inv-world:weatherChanged (condition, previous)`. `world.getState()`, `world.describeWeather()` ("fog off the bay"), `world.setCondition(name)`.

## Places

`world.place(resource, { position, radius, textId, label: { text, height, fontSize, drawDistance }, blip: { library, id, color }, marker: { model, scale }, virtualWorld, canUse(player), onUse(player) })` returns `{ id, setLabel(text), destroy() }`. Built on `ActionPoint` (press Use), `TextLabel`, `Blip`, `Marker`; removed automatically when the owning resource stops. Server-wide caps apply (`docs/lifecycle.md`).
