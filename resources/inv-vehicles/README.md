# inv-vehicles

## Engine

M2O 1.8.2 keeps the engine state on the server, and the driver's game cannot start it. `inv-vehicles` starts the engine when a player takes the driver's seat and stops it when the driver gets out. A locked engine (`vehicle.setEngineLocked(true)`, for car keys later) stays off.

## Fuel (ideas from esx_legacyfuel, rebuilt for M2O)

- Mafia II burns fuel by itself while driving. INV sells it.
- **Pumps**: hold Left Alt and look at a pump: **Fill the tank** or **Fill a gas can**. The car must be within 6 m of the pump with the engine off (get out of it). It is paid in cash with a ledger reason. Pumps are listed in `data/pumps.json` (empty until we have the coordinates); `/pumps` reloads the file (staff). Each station gets a map blip.
- **Gas cans**: `gas_can_empty` filled at a pump becomes `gas_can` (5 gallons). Use it from the inventory next to a car to pour it in; you get the empty can back.
- The car's fuel comes from its last driver, so drive it up to the pump.
- **Prices** in `inv.config.json`:

```json
"fuel": {
  "pricePerGallonCents": 27,
  "taxPercent": 0,
  "gasCanGallons": 5,
  "fillSecondsPerGallon": 0.5,
  "maxFillSeconds": 8,
  "pumpReachM": 6
}
```

27 cents a gallon is the 1951 price. Anything left out uses these defaults.

### pumps.json

```json
{
  "blip": { "library": 0, "id": 12, "color": 6 },
  "stations": [
    { "id": "hunters-point", "label": "Hunters Point Gas", "pumps": [ { "x": 0, "y": 0, "z": 0 }, { "x": 0, "y": 0, "z": 0, "radius": 1.5 } ] }
  ]
}
```

## Odometer

Counted on the server from how far running cars move. Cars nobody owns start with a used-car reading (10,000 to 90,000 miles). Third eye on a car: **Check fuel and mileage**. Saved per car once cars can be owned.

## Export `vehicles`

`startEngine(vehicle)`, `stopEngine(vehicle)`, `seatDriver(player, vehicle)`, `milesOf(vehicle)`, `fuelSettings()`, `reloadPumps(data?)`.

Ideas for later: ownership, keys, garages, plates, trunks, fuel and mileage saved per car, station owners paid.
