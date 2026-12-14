const RES = "inv-vehicles";
const DRIVER_SEAT = 0;

const fs = require("fs");
const path = require("path");

const core = Exports.get("inv-core", "core");

// --- Settings (inv.config.json "fuel") ---------------------------------------------------------------
// 1951: about 27 cents a gallon. Everything here can be changed without touching code.
const FUEL_DEFAULTS = {
    pricePerGallonCents: 27,
    taxPercent: 0,
    gasCanGallons: 5,
    fillSecondsPerGallon: 0.5,
    maxFillSeconds: 8,
    pumpReachM: 6,
};
const LITRES_PER_GALLON = 3.785;
const METRES_PER_MILE = 1609.34;
const ODOMETER_EVERY_MS = 5000;
const ODOMETER_JUMP_M = 300;

function fuelSettings() {
    const custom = core.getSetting("fuel") || {};
    const out = { ...FUEL_DEFAULTS };
    for (const key of Object.keys(FUEL_DEFAULTS)) if (Number.isFinite(custom[key]) && custom[key] >= 0) out[key] = custom[key];
    return out;
}

// M2O 1.8.2 keeps the engine on the server: the driver's client cannot start it, so a car nobody
// starts never drives. INV starts it when someone takes the driver's seat and stops it when they get
// out. A locked engine (setEngineLocked, for car keys later) stays off.
const drivers = new Map();
const takingWheel = new Map();

function startEngine(vehicle) {
    try {
        if (vehicle.getEngineLocked()) return false;
        vehicle.setEngine(true);
        return true;
    } catch (err) {
        core.log(RES, `starting the engine of vehicle ${vehicle.id} failed: ${err.message}`, "warn");
        return false;
    }
}

function stopEngine(vehicle) {
    try {
        vehicle.setEngine(false);
    } catch (err) {
        // gone already
    }
}

// For scripts that warp a player into the driver's seat (putInVehicle fires no enter events).
function seatDriver(player, vehicle) {
    const seated = player.putInVehicle(vehicle, DRIVER_SEAT);
    if (seated) {
        drivers.set(vehicle.id, player.id);
        startEngine(vehicle);
    }
    return seated;
}

Events.on("vehiclePlayerEntering", (vehicle, player, seat) => {
    if (seat === DRIVER_SEAT) takingWheel.set(player.id, vehicle.id);
    else takingWheel.delete(player.id);
});

Events.on("vehiclePlayerEntered", (vehicle, player) => {
    if (takingWheel.get(player.id) !== vehicle.id) return;
    takingWheel.delete(player.id);
    drivers.set(vehicle.id, player.id);
    startEngine(vehicle);
});

Events.on("vehiclePlayerExited", (vehicle, player) => {
    if (drivers.get(vehicle.id) !== player.id) return;
    drivers.delete(vehicle.id);
    stopEngine(vehicle);
});

Events.on("vehicleDestroy", (vehicle) => drivers.delete(vehicle.id));

Events.on("playerDisconnect", (player) => {
    takingWheel.delete(player.id);
    for (const [vehicleId, playerId] of drivers) if (playerId === player.id) drivers.delete(vehicleId);
});

// --- Fuel ----------------------------------------------------------------------------------------
// Mafia II burns fuel by itself while driving. INV sells it: at pumps (third eye on the pump) and in
// gas cans. The car's fuel level comes from its last driver (getFuel / getFuelCapacity, -1 until a
// driver has reported), so a car has to be driven up to the pump.

const pumps = [];
const blips = [];
const odometer = new Map();
const lastSeen = new Map();
let odometerTimer = null;

function spawnedVehicles() {
    return World.vehicles ? World.vehicles.filter(() => true) : [];
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function inventory() {
    try {
        return Exports.get("inv-inventory", "inventory");
    } catch (err) {
        return null;
    }
}

function nearestVehicle(position, range) {
    let best = null;
    for (const vehicle of spawnedVehicles()) {
        let d;
        try {
            d = distance(vehicle.position, position);
        } catch (err) {
            continue;
        }
        if (d <= range && (!best || d < best.d)) best = { vehicle, d };
    }
    return best ? best.vehicle : null;
}

function tankOf(vehicle) {
    const fuel = vehicle.getFuel();
    const capacity = vehicle.getFuelCapacity();
    if (!(fuel >= 0) || !(capacity > 0)) return null;
    return { litres: fuel, capacity, missing: Math.max(0, capacity - fuel) };
}

function gallons(litres) {
    return litres / LITRES_PER_GALLON;
}

function costCents(litres, settings) {
    return Math.ceil(gallons(litres) * settings.pricePerGallonCents * (1 + settings.taxPercent / 100));
}

function setFuelSoon(vehicle, litres) {
    const apply = () => {
        try {
            vehicle.setFuel(litres);
        } catch (err) {
            // gone
        }
    };
    apply();
    setTimeout(apply, 1500);
}

function readyToFill(player, vehicle) {
    if (player.getVehicle()) return "Get out of the car first.";
    if (!vehicle) return "Bring the car up to the pump.";
    if (vehicle.getEngine()) return "Turn the engine off first: get out of the car.";
    if (!tankOf(vehicle)) return "Drive the car up to the pump first, so the gauge reads.";
    return null;
}

async function pay(player, cents, reason) {
    const owner = core.ownerOf(player);
    if (!owner) {
        core.notify(player, "You have no money to pay with yet.");
        return false;
    }
    if (cents === 0) return true;
    const paid = await core.money.remove(owner, "cash", cents, reason, `account:${core.getAccountId(player)}`);
    if (!paid) core.notify(player, `That's ${core.money.format(cents)}. You haven't got enough cash.`);
    return paid;
}

async function fillTank(player, pump) {
    const settings = fuelSettings();
    const vehicle = nearestVehicle(pump.position, settings.pumpReachM);
    const problem = readyToFill(player, vehicle);
    if (problem) return core.notify(player, problem);
    const tank = tankOf(vehicle);
    if (tank.missing < 0.5) return core.notify(player, "The tank is already full.");
    const cents = costCents(tank.missing, settings);
    if (!(await pay(player, cents, `gasoline ${gallons(tank.missing).toFixed(1)} gal at ${pump.station}`))) return;
    const seconds = Math.min(settings.maxFillSeconds, gallons(tank.missing) * settings.fillSecondsPerGallon);
    core.notify(player, `Filling ${gallons(tank.missing).toFixed(1)} gallons for ${core.money.format(cents)}...`, Math.max(2, seconds));
    setTimeout(() => {
        setFuelSoon(vehicle, tank.capacity);
        core.notify(player, "Tank's full.", 4, { type: "success", title: pump.station });
    }, seconds * 1000);
}

async function fillGasCan(player, pump) {
    const inv = inventory();
    if (!inv) return core.notify(player, "Gas cans aren't available.");
    const settings = fuelSettings();
    const pocket = `pocket:${core.ownerOf(player)}`;
    if ((await inv.count(pocket, "gas_can_empty")) < 1) return core.notify(player, "You need an empty gas can.");
    const litres = settings.gasCanGallons * LITRES_PER_GALLON;
    const cents = costCents(litres, settings);
    if (!(await pay(player, cents, `gas can filled at ${pump.station}`))) return;
    const actor = `account:${core.getAccountId(player)}`;
    const owner = core.ownerOf(player);
    if (!(await inv.remove(pocket, "gas_can_empty", 1, { reason: "filled at the pump", actor }))) {
        await core.money.add(owner, "cash", cents, "gas can refund: no empty can", actor);
        return;
    }
    const refusal = await inv.add(pocket, "gas_can", 1, { reason: "filled at the pump", actor });
    if (refusal) {
        await inv.add(pocket, "gas_can_empty", 1, { reason: "gas can refund", actor });
        await core.money.add(owner, "cash", cents, "gas can refund: no room", actor);
        return core.notify(player, `No room for a full can: ${refusal}`);
    }
    core.notify(player, `Filled the can for ${core.money.format(cents)}.`);
}

// Using a full can from the pockets pours it into the nearest car.
async function pourGasCan(player) {
    const settings = fuelSettings();
    const vehicle = nearestVehicle(player.position, 4);
    const problem = readyToFill(player, vehicle);
    if (problem) {
        core.notify(player, problem);
        return false;
    }
    const tank = tankOf(vehicle);
    if (tank.missing < 0.5) {
        core.notify(player, "The tank is already full.");
        return false;
    }
    const litres = Math.min(tank.missing, settings.gasCanGallons * LITRES_PER_GALLON);
    setFuelSoon(vehicle, tank.litres + litres);
    const inv = inventory();
    if (inv) {
        const refusal = await inv.add(`pocket:${core.ownerOf(player)}`, "gas_can_empty", 1, { reason: "gas can poured", actor: `account:${core.getAccountId(player)}` });
        if (refusal) core.notify(player, "No room for the empty can, so you leave it.");
    }
    core.notify(player, `You pour ${gallons(litres).toFixed(1)} gallons in.`);
    return true;
}

function loadPumps() {
    const dirs = [];
    if (typeof __dirname === "string") dirs.push(path.join(__dirname, "..", "data"));
    dirs.push(path.join(process.cwd(), "resources", RES, "data"));
    const dir = dirs.find((d) => fs.existsSync(path.join(d, "pumps.json")));
    if (!dir) return { blip: null, stations: [] };
    return JSON.parse(fs.readFileSync(path.join(dir, "pumps.json"), "utf8"));
}

function clearPumps() {
    for (const pump of pumps.splice(0)) core.target.removePoint(RES, pump.name);
    for (const blip of blips.splice(0)) {
        try {
            blip.destroy();
        } catch (err) {
            // gone
        }
    }
}

function setupPumps(data = loadPumps()) {
    clearPumps();
    for (const [s, station] of (data.stations || []).entries()) {
        const label = String(station.label || `Gas station ${s + 1}`);
        const id = String(station.id || s + 1).replace(/[^A-Za-z0-9_-]/g, "");
        for (const [i, p] of (station.pumps || []).entries()) {
            if (![p.x, p.y, p.z].every(Number.isFinite)) {
                core.log(RES, `pump ${i + 1} of ${label} has no x, y, z; skipped`, "warn");
                continue;
            }
            const pump = { name: `${RES}:pump-${id}-${i + 1}`, station: label, position: { x: p.x, y: p.y, z: p.z } };
            core.target.addPoint(RES, {
                name: pump.name,
                position: pump.position,
                radius: p.radius || 1.5,
                label,
                options: [
                    { name: `${RES}:fill`, label: "Fill the tank", distance: 3, onSelect: (player) => fillTank(player, pump) },
                    { name: `${RES}:can`, label: "Fill a gas can", distance: 3, onSelect: (player) => fillGasCan(player, pump) },
                ],
            });
            pumps.push(pump);
        }
        const first = (station.pumps || [])[0];
        if (data.blip && first && typeof Blip !== "undefined") {
            try {
                blips.push(Blip.create(first.x, first.y, first.z, data.blip.library, data.blip.id, data.blip.color));
            } catch (err) {
                core.log(RES, `blip for ${label} failed: ${err.message}`, "warn");
            }
        }
    }
    return pumps.length;
}

// --- Odometer --------------------------------------------------------------------------------------
// Counted on the server from where running cars move. Kept with the car while it exists; saved per
// car once cars can be owned. Cars nobody owns start with a used-car reading.

function milesOf(vehicle) {
    if (!odometer.has(vehicle.id)) odometer.set(vehicle.id, (10000 + Math.random() * 80000) * METRES_PER_MILE);
    return odometer.get(vehicle.id) / METRES_PER_MILE;
}

function tickOdometer() {
    const alive = new Set();
    for (const vehicle of spawnedVehicles()) {
        alive.add(vehicle.id);
        let position;
        let running;
        try {
            position = vehicle.position;
            running = vehicle.getEngine();
        } catch (err) {
            continue;
        }
        const before = lastSeen.get(vehicle.id);
        lastSeen.set(vehicle.id, { x: position.x, y: position.y, z: position.z });
        if (!running || !before) continue;
        const moved = distance(before, position);
        if (moved < ODOMETER_JUMP_M) {
            milesOf(vehicle);
            odometer.set(vehicle.id, odometer.get(vehicle.id) + moved);
        }
    }
    for (const id of [...lastSeen.keys()]) {
        if (!alive.has(id)) {
            lastSeen.delete(id);
            odometer.delete(id);
        }
    }
}

function registerFuelTargets() {
    core.target.add(RES, {
        name: `${RES}:gauges`,
        kinds: ["vehicle"],
        label: "Check fuel and mileage",
        distance: 3,
        order: 50,
        onSelect(player, target) {
            const vehicle = target.entity;
            const tank = tankOf(vehicle);
            const fuelText = tank ? `${gallons(tank.litres).toFixed(1)} of ${gallons(tank.capacity).toFixed(0)} gallons` : "gauge not read yet";
            core.notify(player, `Fuel: ${fuelText}. Odometer: ${Math.round(milesOf(vehicle)).toLocaleString("en-US")} miles.`, 6);
        },
    });
    const inv = inventory();
    if (inv) inv.registerUsable(RES, "gas_can", (player) => pourGasCan(player));
}

Exports.register("vehicles", {
    startEngine,
    stopEngine,
    seatDriver,
    milesOf,
    fuelSettings,
    reloadPumps: (data) => setupPumps(data || loadPumps()),
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.ready()
        .then(() => {
            registerFuelTargets();
            const count = setupPumps();
            odometerTimer = setInterval(tickOdometer, ODOMETER_EVERY_MS);
            core.registerCommand(RES, "pumps", {
                permission: "staff.world",
                help: "Reload the gas pumps from data/pumps.json",
                handler(player) {
                    core.reply(player, `${setupPumps(loadPumps())} pumps loaded.`);
                },
            });
            const settings = fuelSettings();
            core.log(RES, `ready: engines start with the driver; ${count} pumps; gasoline ${core.money.format(settings.pricePerGallonCents)} a gallon${settings.taxPercent ? ` + ${settings.taxPercent}% tax` : ""}`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) return;
    clearInterval(odometerTimer);
    clearPumps();
});
