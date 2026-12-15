# Changelog

## Unreleased

### Fixed
- **Falling from the sky / half-loaded city on join.** A player whose saved spot is unusable is held still while the city loads and put on the ground; if the ground never loads they go to the nearest safe spot (`safeSpots` in `inv.config.json`, the train station by default) instead of being dropped from high up.
- **Position saved as 0, 0, 0 on leaving.** The game may report nothing once a player is gone, so the server keeps a snapshot every 3 seconds (position, weapons) and saves that. Heights under the map or high in the sky are never saved.
- **Snapped back to the game's spawn after joining.** The server checks a few times in the first 10 seconds and puts the player back on their spot.
- **Falling through the map.** The game notices a long drop and the player is put back where they last stood, or on the ground.
- **Stuck after getting out of an ambience car.** Parked cars are never destroyed, locked or re-modelled while someone sits in or next to them.
- **Ambience cars sinking into the ground.** They are put back on their spot.
