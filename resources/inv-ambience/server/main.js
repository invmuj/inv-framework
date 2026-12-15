const RES = "inv-ambience";
const PERMISSION = "staff.ambience";
const TICK_MS = 2000;
const NPC_RANGE_M = 120;
const NPC_KEEP_M = 150;
const CAR_CLEAR_M = 6;
const CAR_GAP_M = 3.5;
const NPC_CLEAR_M = 1.2;
const NPC_CAR_GAP_M = 2.5;
const CAR_SOFT_CAP = 200;
const CAR_TAKEN_M = 5;
const CAR_SANK_M = 1.5;
const CAR_LIFT_EVERY_MS = 4000;
const TAKEN_EXPIRE_MS = 2 * 60000;
const TAKEN_NEAR_M = 100;
const NEARBY_M = 60;
// At most this many NPCs at once for the whole server (the demo stops at 16; the engine limit is unknown).
// A parked car someone drove off is replaced only after a while, and only out of everyone's sight.
const limits = { npcs: 16, carReplaceAfterMs: 5 * 60000, carReplaceUnseenM: 150 };
const RETRY_MS = 60000;
const PAGE = 40;
const PREVIEW_DEBOUNCE_MS = 350;
const SAVE_DEBOUNCE_MS = 500;
const FULL_TANK = 1000;
const LABEL_MAX = 48;

const fs = require("fs");
const path = require("path");

const db = Exports.get("inv-data", "db");
const core = Exports.get("inv-core", "core");
const menu = Exports.get("inv-menu", "menu");

const MIGRATIONS = [
    {
        id: "001_ambience",
        up: [
            `CREATE TABLE IF NOT EXISTS inv_ambience_npcs (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                label VARCHAR(48) NOT NULL,
                model INT NOT NULL,
                x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL,
                rw DOUBLE NOT NULL DEFAULT 1, rx DOUBLE NOT NULL DEFAULT 0, ry DOUBLE NOT NULL DEFAULT 0, rz DOUBLE NOT NULL DEFAULT 0,
                anim VARCHAR(64) NULL,
                anim_loop TINYINT(1) NOT NULL DEFAULT 1,
                walk_style VARCHAR(48) NULL,
                hour_from TINYINT NOT NULL DEFAULT 0,
                hour_to TINYINT NOT NULL DEFAULT 24,
                invincible TINYINT(1) NOT NULL DEFAULT 0,
                frozen TINYINT(1) NOT NULL DEFAULT 1,
                nametag TINYINT(1) NOT NULL DEFAULT 0,
                enabled TINYINT(1) NOT NULL DEFAULT 1,
                updated_by VARCHAR(64) NULL,
                updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS inv_ambience_cars (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                label VARCHAR(48) NOT NULL,
                model VARCHAR(48) NOT NULL,
                x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL,
                rw DOUBLE NOT NULL DEFAULT 1, rx DOUBLE NOT NULL DEFAULT 0, ry DOUBLE NOT NULL DEFAULT 0, rz DOUBLE NOT NULL DEFAULT 0,
                locked TINYINT(1) NOT NULL DEFAULT 1,
                enabled TINYINT(1) NOT NULL DEFAULT 1,
                updated_by VARCHAR(64) NULL,
                updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: "002_zones",
        up: [
            `CREATE TABLE IF NOT EXISTS inv_ambience_zones (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                label VARCHAR(48) NOT NULL,
                type VARCHAR(24) NOT NULL,
                x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL,
                radius INT NOT NULL DEFAULT 150,
                updated_by VARCHAR(64) NULL,
                updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            "ALTER TABLE inv_ambience_cars ADD COLUMN random_model TINYINT(1) NOT NULL DEFAULT 0",
        ],
    },
];

// Car tiers for parked cars, by what people in that part of Empire Bay could afford in 1951.
const CAR_TIERS = {
    luxury: ["lassiter_69", "lassiter_75_pha", "jefferson_futura_pha", "quicksilver_windsor_pha", "isw_508", "smith_stingray_pha", "ascot_baileys200_pha"],
    middle: ["smith_mainline_pha", "smith_200_pha", "shubert_frigate_pha", "shubert_beverly", "jefferson_provincial", "potomac_indian", "ulver_newyorker", "smith_wagon_pha", "houston_wasp_pha", "walter_coupe"],
    cheap: ["shubert_38", "shubert_34", "smith_coupe", "smith_v8", "walker_rocket", "berkley_kingfisher_pha"],
    hotrod: ["hot_rod_1", "hot_rod_2", "hot_rod_3"],
    light_work: ["shubert_pickup", "shubert_panel", "smith_truck"],
    heavy_work: ["shubert_truck_cc", "shubert_truck_ct", "shubert_truck_qd", "shubert_truck_sg", "shubert_truck_sp", "milk_truck", "hank_b", "hank_fueltank", "fuel_tank"],
    taxi: ["shubert_taxi", "quicksilver_windsor_taxi_pha"],
};

// Zone types. Weights say how often each tier is picked for a random parked car.
const ZONE_TYPES = {
    wealthy: { label: "Wealthy", hint: "Hill Wood, Highbrook, Uptown", weights: { luxury: 3, middle: 1 } },
    downtown: { label: "Downtown & shops", hint: "Midtown, Empire Bay centre", weights: { middle: 3, luxury: 1, taxi: 1 } },
    residential: { label: "Residential", hint: "Little Italy, Kingston, Greenfield, Oakwood", weights: { middle: 2, cheap: 2 } },
    working: { label: "Working class", hint: "Hunters Point, Southport, Dipton", weights: { cheap: 4, middle: 1, light_work: 1, hotrod: 1 } },
    chinatown: { label: "Chinatown", hint: "Chinatown", weights: { cheap: 2, middle: 1, light_work: 1 } },
    industrial: { label: "Industrial & docks", hint: "Port, Oyster Bay, Millville", weights: { heavy_work: 2, light_work: 2, cheap: 1 } },
    outskirts: { label: "Outskirts & country", hint: "Riverside, Sand Island, country roads", weights: { cheap: 2, light_work: 2, hotrod: 1 } },
};
const ZONE_TYPE_IDS = Object.keys(ZONE_TYPES);
const DEFAULT_ZONE_TYPE = "residential";

const NPC_FIELDS = ["label", "model", "x", "y", "z", "rw", "rx", "ry", "rz", "anim", "anim_loop", "walk_style", "hour_from", "hour_to", "invincible", "frozen", "nametag", "enabled"];
const CAR_FIELDS = ["label", "model", "x", "y", "z", "rw", "rx", "ry", "rz", "locked", "enabled", "random_model"];
const ZONE_FIELDS = ["label", "type", "x", "y", "z", "radius"];
const BOOL_FIELDS = new Set(["anim_loop", "invincible", "frozen", "nametag", "enabled", "locked", "random_model"]);

// --- Reference data (reference, built by tools/ambience/build-lists.py) -----------------------

const lists = { categories: [], walkStyles: [], characters: [], vehicles: [] };
const characterByIndex = new Map();
const vehicleByName = new Map();

function dataDir() {
    const candidates = [];
    if (typeof __dirname === "string") candidates.push(path.join(__dirname, "..", "data"));
    candidates.push(path.join(process.cwd(), "resources", RES, "data"));
    const found = candidates.find((dir) => fs.existsSync(path.join(dir, "vehicles.json")));
    if (!found) throw new Error(`data folder not found (looked in ${candidates.join(", ")})`);
    return found;
}

// Animations and characters belong to inv-player; vehicles are ours.
function loadLists() {
    const shared = Exports.get("inv-player", "player").lists();
    lists.categories = shared.categories;
    lists.walkStyles = shared.walkStyles;
    lists.characters = shared.characters;
    lists.vehicles = JSON.parse(fs.readFileSync(path.join(dataDir(), "vehicles.json"), "utf8")).vehicles;
    characterByIndex.clear();
    for (const c of lists.characters) characterByIndex.set(c.index, c);
    vehicleByName.clear();
    for (const v of lists.vehicles) vehicleByName.set(v.name, v);
}

function characterLabel(model) {
    const c = characterByIndex.get(model);
    return c ? `${c.model} (#${model})` : `#${model}`;
}

function vehicleLabel(model) {
    const v = vehicleByName.get(model);
    return v ? v.label : model;
}

function zoneAt(point) {
    let best = null;
    for (const zone of zones.values()) {
        const d = Math.hypot(point.x - zone.x, point.y - zone.y);
        if (d <= zone.radius && (!best || zone.radius < best.radius)) best = zone;
    }
    return best;
}

function zoneTypeAt(point) {
    const zone = zoneAt(point);
    return zone ? zone.type : DEFAULT_ZONE_TYPE;
}

function zoneText(point) {
    const zone = zoneAt(point);
    return zone ? `${zone.label} (${ZONE_TYPES[zone.type].label})` : "no zone";
}

function suggestedCars(type) {
    const weights = (ZONE_TYPES[type] || ZONE_TYPES[DEFAULT_ZONE_TYPE]).weights;
    return Object.keys(weights).flatMap((tier) => CAR_TIERS[tier]).filter((name) => vehicleByName.has(name));
}

function randomCarFor(type) {
    const weights = (ZONE_TYPES[type] || ZONE_TYPES[DEFAULT_ZONE_TYPE]).weights;
    const bag = Object.entries(weights).flatMap(([tier, weight]) => CAR_TIERS[tier].filter((n) => vehicleByName.has(n)).flatMap((n) => Array(weight).fill(n)));
    return bag[Math.floor(Math.random() * bag.length)] || "shubert_38";
}

function groupBy(items, key) {
    const groups = new Map();
    for (const item of items) {
        const k = key(item);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(item);
    }
    return groups;
}

// --- State -----------------------------------------------------------------------------------------

const npcs = new Map();
const cars = new Map();
const zones = new Map();
const liveNpcs = new Map();
const liveCars = new Map();
const takenCars = [];
const failedAt = new Map();
const editing = new Map();
const saveTimers = new Map();
const previewTimers = new Map();
let previewAll = false;
let capWarned = false;
let ticker = null;

function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function spawnedVehicles() {
    return World.vehicles ? World.vehicles.filter(() => true) : [];
}

// Something already stands on the spot: a player, or a car (a taken parked car, someone's own car).
// The spawn waits for the next tick instead of dropping an entity into it.
function spotBlocked(point, playerGap, carGap, players) {
    if (playerGap > 0 && players.some((p) => distance(p.position, point) < playerGap)) return true;
    return spawnedVehicles().some((v) => {
        try {
            return distance(v.position, point) < carGap;
        } catch (err) {
            return false;
        }
    });
}

function nearestPlayer(players, point) {
    let best = Infinity;
    for (const p of players) best = Math.min(best, distance(p.position, point));
    return best;
}

function quatOf(row) {
    return new Quaternion(row.rw, row.rx, row.ry, row.rz);
}

function setPose(row, position, rotation) {
    row.x = position.x;
    row.y = position.y;
    row.z = position.z;
    if (rotation) {
        row.rw = rotation.w;
        row.rx = rotation.x;
        row.ry = rotation.y;
        row.rz = rotation.z;
    }
}

function inHours(row, hour) {
    const from = row.hour_from;
    const to = row.hour_to;
    if (from === to || (from === 0 && to === 24)) return true;
    return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

function actorName(player) {
    const session = core.getSession(player);
    return session ? session.name : player.nickname;
}

function normalizeRow(row, fields) {
    const out = { id: Number(row.id) };
    for (const field of fields) out[field] = BOOL_FIELDS.has(field) ? !!Number(row[field]) : row[field];
    return out;
}

// --- Persistence -----------------------------------------------------------------------------------

async function loadAll() {
    npcs.clear();
    cars.clear();
    for (const row of await db.query(`SELECT id, ${NPC_FIELDS.join(", ")} FROM inv_ambience_npcs`)) {
        const npc = normalizeRow(row, NPC_FIELDS);
        npc.model = Number(npc.model);
        npc.hour_from = Number(npc.hour_from);
        npc.hour_to = Number(npc.hour_to);
        npcs.set(npc.id, npc);
    }
    for (const row of await db.query(`SELECT id, ${CAR_FIELDS.join(", ")} FROM inv_ambience_cars`)) {
        const car = normalizeRow(row, CAR_FIELDS);
        cars.set(car.id, car);
    }
    zones.clear();
    for (const row of await db.query(`SELECT id, ${ZONE_FIELDS.join(", ")} FROM inv_ambience_zones`)) {
        const zone = normalizeRow(row, ZONE_FIELDS);
        zone.radius = Number(zone.radius);
        if (!ZONE_TYPES[zone.type]) zone.type = DEFAULT_ZONE_TYPE;
        zones.set(zone.id, zone);
    }
}

function tableOf(kind) {
    if (kind === "npc") return { table: "inv_ambience_npcs", fields: NPC_FIELDS, rows: npcs };
    if (kind === "zone") return { table: "inv_ambience_zones", fields: ZONE_FIELDS, rows: zones };
    return { table: "inv_ambience_cars", fields: CAR_FIELDS, rows: cars };
}

function values(row, fields) {
    return fields.map((f) => (BOOL_FIELDS.has(f) ? (row[f] ? 1 : 0) : row[f] === undefined ? null : row[f]));
}

async function insertRow(kind, row, actor) {
    const { table, fields, rows } = tableOf(kind);
    const result = await db.execute(
        `INSERT INTO ${table} (${fields.join(", ")}, updated_by) VALUES (${fields.map(() => "?").join(", ")}, ?)`,
        [...values(row, fields), actor]
    );
    row.id = Number(result.insertId);
    rows.set(row.id, row);
    core.log(RES, `${actor} added ${kind} #${row.id} '${row.label}'`, "audit");
    return row;
}

function saveSoon(kind, row, actor) {
    const key = `${kind}:${row.id}`;
    const pending = saveTimers.get(key);
    if (pending) clearTimeout(pending.timer);
    const run = () => {
        saveTimers.delete(key);
        const { table, fields } = tableOf(kind);
        return db.execute(
            `UPDATE ${table} SET ${fields.map((f) => `${f} = ?`).join(", ")}, updated_by = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
            [...values(row, fields), actor, row.id]
        ).catch((err) => core.log(RES, `saving ${kind} #${row.id} failed: ${err.message}`, "error"));
    };
    saveTimers.set(key, { timer: setTimeout(run, SAVE_DEBOUNCE_MS), run });
}

function flushSaves() {
    return Promise.all([...saveTimers.values()].map((pending) => {
        clearTimeout(pending.timer);
        return pending.run();
    }));
}

async function deleteRow(kind, row, actor) {
    const { table, rows } = tableOf(kind);
    const pending = saveTimers.get(`${kind}:${row.id}`);
    if (pending) clearTimeout(pending.timer);
    saveTimers.delete(`${kind}:${row.id}`);
    if (kind === "npc") despawnNpc(row.id);
    else if (kind === "car" && !despawnCar(row.id)) {
        // Someone sits in it: it stays as an ordinary car and goes like a taken one.
        takenCars.push({ vehicle: liveCars.get(row.id), lastNear: Date.now() });
        liveCars.delete(row.id);
    }
    rows.delete(row.id);
    await db.execute(`DELETE FROM ${table} WHERE id = ?`, [row.id]);
    core.log(RES, `${actor} deleted ${kind} #${row.id} '${row.label}'`, "audit");
}

// --- Spawning --------------------------------------------------------------------------------------

function safeDestroy(entity) {
    try {
        entity.destroy();
    } catch (err) {
        // already gone
    }
}

// NPCs hold the pose they spawn in (M2O 1.8.2). The animation and walk style are stored for when the
// engine can play them on NPCs, and published in the state bag for client scripts.
function applyBehavior(npc, row) {
    try {
        if (npc.state && typeof npc.state.set === "function") {
            npc.state.set("inv:anim", row.anim || null);
            npc.state.set("inv:animLoop", !!row.anim_loop);
            npc.state.set("inv:walkStyle", row.walk_style || null);
        }
        if (row.anim && typeof npc.playAnim === "function") npc.playAnim(row.anim, !!row.anim_loop);
        if (row.walk_style && typeof npc.setAnimStyle === "function") npc.setAnimStyle("common", row.walk_style);
    } catch (err) {
        core.log(RES, `npc #${row.id} behaviour failed: ${err.message}`, "warn");
    }
}

function spawnNpc(row) {
    const key = `npc:${row.id}`;
    if (Date.now() - (failedAt.get(key) || 0) < RETRY_MS) return;
    try {
        const npc = Npc.create(row.x, row.y, row.z, row.model, row.label, quatOf(row), !!row.invincible);
        npc.frozen = !!row.frozen;
        if (row.nametag) npc.setNametagVisible(true);
        applyBehavior(npc, row);
        liveNpcs.set(row.id, npc);
        failedAt.delete(key);
    } catch (err) {
        failedAt.set(key, Date.now());
        if (/limit/i.test(err.message)) {
            if (!capWarned) core.log(RES, `the engine's NPC limit was reached at ${liveNpcs.size} NPCs`, "warn");
            capWarned = true;
        } else {
            core.log(RES, `npc #${row.id} (model ${row.model}) failed to spawn: ${err.message}`, "warn");
        }
    }
}

function despawnNpc(id) {
    const npc = liveNpcs.get(id);
    if (!npc) return;
    liveNpcs.delete(id);
    safeDestroy(npc);
}

function fillTank(vehicle) {
    const fill = () => {
        try {
            vehicle.setFuel(FULL_TANK);
        } catch (err) {
            // destroyed in the meantime
        }
    };
    fill();
    setTimeout(fill, 1500);
}

function spawnCar(row) {
    const key = `car:${row.id}`;
    if (Date.now() - (failedAt.get(key) || 0) < RETRY_MS) return;
    try {
        const model = row.random_model ? randomCarFor(zoneTypeAt(row)) : row.model;
        const vehicle = Vehicle.spawn(model, new Vector3(row.x, row.y, row.z + 0.25), quatOf(row));
        applyLock(row, vehicle);
        fillTank(vehicle);
        liveCars.set(row.id, vehicle);
        failedAt.delete(key);
    } catch (err) {
        failedAt.set(key, Date.now());
        core.log(RES, `car #${row.id} (${row.model}) failed to spawn: ${err.message}`, "warn");
    }
}

// Someone sits in the car or stands right at it (getting in or out). Destroying, locking or re-modelling
// a car then leaves them stuck in place once they are out.
const SEATED_M = 3;
function occupied(vehicle) {
    let at = null;
    try {
        at = vehicle.position;
    } catch (err) {
        at = null;
    }
    return onlinePlayers().some((p) => {
        try {
            if (p.getVehicle && p.getVehicle() === vehicle) return true;
            return !!at && distance(p.position, at) < SEATED_M;
        } catch (err) {
            return false;
        }
    });
}

// Locked as the row says, but never while someone is in it or at it, or while it is being edited.
const lockState = new WeakMap();
function applyLock(row, vehicle) {
    const want = !!row.locked && !occupied(vehicle) && !isEditing("car", row.id);
    if (lockState.get(vehicle) === want) return;
    try {
        vehicle.setLocked(want);
        lockState.set(vehicle, want);
    } catch (err) {
        lockState.delete(vehicle);
    }
}

const pendingModel = new Map();

// false: someone is in it, so it stays.
function despawnCar(id) {
    const vehicle = liveCars.get(id);
    if (!vehicle) return true;
    if (occupied(vehicle)) return false;
    liveCars.delete(id);
    safeDestroy(vehicle);
    return true;
}

function moveCar(row) {
    const vehicle = liveCars.get(row.id);
    if (!vehicle) return false;
    try {
        vehicle.position = new Vector3(row.x, row.y, row.z + 0.25);
        vehicle.rotation = quatOf(row);
        return true;
    } catch (err) {
        return false;
    }
}

function respawn(kind, id) {
    if (kind === "npc") despawnNpc(id);
    else if (!despawnCar(id)) return moveCar(cars.get(id)); // someone's in it: move it instead
    failedAt.delete(`${kind}:${id}`);
    tick();
}

function warnSharedEdit(player, kind, id) {
    for (const [playerId, target] of editing) {
        if (playerId === player.id || target.kind !== kind || target.id !== id) continue;
        const other = onlinePlayers().find((p) => p.id === playerId);
        if (!other) continue;
        core.notify(player, `${other.nickname} is editing this too: the last change wins.`);
        core.notify(other, `${player.nickname} opened the ${KIND_LABEL[kind]} you're editing.`);
    }
}

function isEditing(kind, id) {
    for (const target of editing.values()) if (target.kind === kind && target.id === id) return true;
    return false;
}

// The NPC cap is shared by the whole server, so it is handed out in turns: each player's nearest
// NPC, then each player's second nearest, and so on. Players far apart both get some.
function tickNpcs(players, hour) {
    const eligible = [];
    const keep = new Set();
    for (const row of npcs.values()) {
        if (isEditing("npc", row.id)) keep.add(row.id);
        else if (row.enabled && (previewAll || inHours(row, hour))) eligible.push(row);
    }
    const queues = players.map((p) =>
        eligible
            .map((row) => ({ row, d: distance(p.position, row) }))
            .filter(({ row, d }) => d <= (liveNpcs.has(row.id) ? NPC_KEEP_M : NPC_RANGE_M))
            .sort((a, b) => a.d - b.d)
    );
    for (let round = 0; keep.size < limits.npcs && queues.some((q) => round < q.length); round++) {
        for (const queue of queues) {
            if (keep.size >= limits.npcs) break;
            if (round < queue.length) keep.add(queue[round].row.id);
        }
    }
    for (const id of [...liveNpcs.keys()]) if (!keep.has(id)) despawnNpc(id);
    for (const id of keep) {
        const row = npcs.get(id);
        if (!liveNpcs.has(id) && !spotBlocked(row, NPC_CLEAR_M, NPC_CAR_GAP_M, players)) spawnNpc(row);
    }
}

// Parked cars stay spawned: the engine streams entities to nearby clients by itself, and every
// spawn or destroy prints a debug line in the server console.
function tickCars(players) {
    for (const row of cars.values()) {
        const vehicle = liveCars.get(row.id);
        const d = nearestPlayer(players, row);
        const pinned = isEditing("car", row.id);
        if (vehicle) {
            applyLock(row, vehicle);
            if (pendingModel.has(row.id) && !occupied(vehicle)) {
                const model = pendingModel.get(row.id);
                pendingModel.delete(row.id);
                previewCarModel(row, model);
                continue;
            }
            let moved = 0;
            try {
                moved = distance(vehicle.position, row);
            } catch (err) {
                liveCars.delete(row.id);
                continue;
            }
            // A parked car that sank through the ground (spawned where the city wasn't loaded yet): put back.
            let sank = false;
            try {
                const vp = vehicle.position;
                sank = Math.hypot(vp.x - row.x, vp.y - row.y) < CAR_TAKEN_M * 2 && vp.z < row.z - CAR_SANK_M && !occupied(vehicle);
            } catch (err) {
                sank = false;
            }
            if (sank && Date.now() - (row.liftedAt || 0) > CAR_LIFT_EVERY_MS) {
                row.liftedAt = Date.now();
                moveCar(row);
                continue;
            }
            if (moved > CAR_TAKEN_M && !pinned && !sank) {
                liveCars.delete(row.id);
                row.takenAt = Date.now();
                takenCars.push({ vehicle, lastNear: Date.now() });
            } else if (!row.enabled && !pinned) {
                despawnCar(row.id);
            }
        } else if (row.enabled && (pinned || d > CAR_CLEAR_M) && liveCars.size + takenCars.length < CAR_SOFT_CAP && !spotBlocked(row, 0, CAR_GAP_M, players)) {
            const waiting = row.takenAt && !pinned && (Date.now() - row.takenAt < limits.carReplaceAfterMs || d < limits.carReplaceUnseenM);
            if (waiting) continue;
            row.takenAt = null;
            spawnCar(row);
        }
    }
    const now = Date.now();
    for (let i = takenCars.length - 1; i >= 0; i--) {
        const taken = takenCars[i];
        let position;
        try {
            position = taken.vehicle.position;
        } catch (err) {
            takenCars.splice(i, 1);
            continue;
        }
        if (nearestPlayer(players, position) <= TAKEN_NEAR_M) taken.lastNear = now;
        else if (now - taken.lastNear > TAKEN_EXPIRE_MS) {
            safeDestroy(taken.vehicle);
            takenCars.splice(i, 1);
        }
    }
}

function tick() {
    try {
        const players = onlinePlayers().filter((p) => !p.virtualWorld);
        tickNpcs(players, World.getTime().hour);
        tickCars(players);
    } catch (err) {
        core.log(RES, `tick failed: ${err.stack || err.message}`, "error");
    }
}

// --- Editor ----------------------------------------------------------------------------------------

function debounced(key, fn) {
    clearTimeout(previewTimers.get(key));
    previewTimers.set(key, setTimeout(() => {
        previewTimers.delete(key);
        fn();
    }, PREVIEW_DEBOUNCE_MS));
}

function hourLabel(h) {
    return `${String(h).padStart(2, "0")}:00`;
}

function hoursText(row) {
    return row.hour_from === row.hour_to || (row.hour_from === 0 && row.hour_to === 24) ? "all day" : `${hourLabel(row.hour_from)}-${hourLabel(row.hour_to)}`;
}

function open(player, name, data, handlers) {
    return menu.open(RES, player, RES, name, { align: "top-left", ...data }, handlers);
}

function openMain(player) {
    const here = player.position;
    const nearby = [
        ...[...npcs.values()].map((row) => ({ kind: "npc", row, d: distance(here, row) })),
        ...[...cars.values()].map((row) => ({ kind: "car", row, d: distance(here, row) })),
        ...[...zones.values()].map((row) => ({ kind: "zone", row, d: Math.max(0, distance(here, row) - row.radius) })),
    ].filter((e) => e.d <= NEARBY_M).sort((a, b) => a.d - b.d).slice(0, 30);
    const inCar = !!player.getVehicle();
    open(player, "main", {
        title: "Ambience",
        subtitle: `You are in: ${menu.escape(zoneText(here))}`,
        description: `${npcs.size} NPCs and ${cars.size} parked cars. ${liveNpcs.size} NPCs and ${liveCars.size} cars are out right now.`,
        elements: [
            { label: "Here", type: "separator" },
            { label: "New NPC here", value: { act: "newNpc" }, description: "Placed where you stand, facing your way. Step aside once it appears." },
            { label: inCar ? "Park this car here" : "New parked car here", value: { act: "newCar" }, description: inCar ? "Saves your car's model and spot. It becomes the parked car." : "A car that suits this zone appears under you with you at the wheel. Drive it into place, then Move here." },
            { label: `Nearby (${NEARBY_M} m)`, type: "separator" },
            ...(nearby.length
                ? nearby.map((e) => ({
                      label: `${KIND_LABEL[e.kind]} #${e.row.id} ${menu.escape(e.row.label)}`,
                      rightLabel: e.kind === "zone" && e.d === 0 ? "inside" : `${Math.round(e.d)} m`,
                      value: { act: "edit", kind: e.kind, id: e.row.id },
                      submenu: true,
                  }))
                : [{ label: "Nothing placed nearby", unselectable: true }]),
            { label: "Everything", type: "separator" },
            { label: "All NPCs", rightLabel: String(npcs.size), value: { act: "list", kind: "npc" }, submenu: true },
            { label: "All parked cars", rightLabel: String(cars.size), value: { act: "list", kind: "car" }, submenu: true },
            { label: "Zones", type: "separator" },
            { label: "New zone here", value: { act: "newZone" }, description: "A circle around you. Its type decides which cars are suggested and picked at random." },
            { label: "All zones", rightLabel: String(zones.size), value: { act: "list", kind: "zone" }, submenu: true },
            { label: "Editor", type: "separator" },
            { label: "Show every NPC (ignore hours)", type: "checkbox", value: previewAll, description: "Shared by everyone: NPCs outside their hours appear too." },
            { label: "Reload from database", value: { act: "reload" } },
        ],
    }, {
        onChange(p, element) {
            if (element.type === "checkbox") {
                previewAll = element.value;
                tick();
            }
        },
        async onSubmit(p, element, handle) {
            const value = element.value || {};
            if (value.act === "newNpc") return createNpc(p);
            if (value.act === "newCar") return createCar(p);
            if (value.act === "newZone") return createZone(p);
            if (value.act === "edit") return openEditor(p, value.kind, value.id);
            if (value.act === "list") return openList(p, value.kind, 0);
            if (value.act === "reload") {
                await reload();
                core.reply(p, `Reloaded ${npcs.size} NPCs and ${cars.size} parked cars.`);
                handle.close();
            }
        },
    });
}

const KIND_LABEL = { npc: "NPC", car: "Car", zone: "Zone" };
const LIST_TITLE = { npc: "All NPCs", car: "All parked cars", zone: "All zones" };

function openEditor(player, kind, id) {
    if (kind === "npc") return openNpc(player, id);
    if (kind === "zone") return openZone(player, id);
    return openCar(player, id);
}

function openList(player, kind, page) {
    const rows = [...tableOf(kind).rows.values()].sort((a, b) => a.id - b.id);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    const slice = rows.slice(page * PAGE, page * PAGE + PAGE);
    const here = player.position;
    open(player, "list", {
        title: LIST_TITLE[kind],
        subtitle: `Page ${page + 1} of ${pages}`,
        elements: [
            ...(slice.length ? [] : [{ label: "Nothing yet", unselectable: true }]),
            ...slice.map((row) => ({
                label: `#${row.id} ${menu.escape(row.label)}${row.enabled === false ? " (off)" : ""}${kind === "zone" ? ` · ${ZONE_TYPES[row.type].label}` : ""}`,
                rightLabel: `${Math.round(distance(here, row))} m`,
                value: { id: row.id },
                submenu: true,
            })),
            ...(page > 0 ? [{ label: "‹ Previous page", value: { page: page - 1 } }] : []),
            ...(page < pages - 1 ? [{ label: "Next page ›", value: { page: page + 1 } }] : []),
        ],
    }, {
        onSubmit(p, element) {
            const value = element.value || {};
            if (value.page !== undefined) return openList(p, kind, value.page);
            if (value.id) return openEditor(p, kind, value.id);
        },
    });
}

async function createNpc(player) {
    const fallback = lists.characters.find((c) => c.category === "citizens") || lists.characters[0];
    const row = {
        label: "Citizen",
        model: fallback ? fallback.index : 0,
        anim: null,
        anim_loop: true,
        walk_style: null,
        hour_from: 0,
        hour_to: 24,
        invincible: false,
        frozen: true,
        nametag: false,
        enabled: true,
    };
    setPose(row, player.position, player.rotation);
    await insertRow("npc", row, actorName(player));
    openNpc(player, row.id);
}

function seatDriver(player, vehicle) {
    try {
        return Exports.get("inv-vehicles", "vehicles").seatDriver(player, vehicle);
    } catch (err) {
        const seated = player.putInVehicle(vehicle, 0);
        if (seated) vehicle.setEngine(true);
        return seated;
    }
}

function modelNameOf(vehicle) {
    return typeof vehicle.model === "string" ? vehicle.model : (lists.vehicles[vehicle.model] || {}).name;
}

// The car the editor sits in becomes the parked car instead of spawning a second one on top of it.
function adoptVehicle(row, vehicle) {
    row.model = modelNameOf(vehicle) || row.model;
    liveCars.set(row.id, vehicle);
    applyLock(row, vehicle);
}

async function createCar(player) {
    const own = player.getVehicle();
    const row = { label: "Parked car", model: "shubert_38", locked: true, enabled: true, random_model: false };
    if (own) {
        row.model = modelNameOf(own) || row.model;
        setPose(row, own.position, own.rotation);
    } else {
        const p = player.position;
        setPose(row, { x: p.x, y: p.y, z: p.z + 0.5 }, player.rotation);
        row.model = randomCarFor(zoneTypeAt(row));
    }
    row.label = vehicleLabel(row.model);
    await insertRow("car", row, actorName(player));
    if (own) {
        adoptVehicle(row, own);
    } else {
        editing.set(player.id, { kind: "car", id: row.id });
        tick();
        const vehicle = liveCars.get(row.id);
        if (vehicle) {
            applyLock(row, vehicle);
            seatDriver(player, vehicle);
        }
    }
    openCar(player, row.id);
}

async function createZone(player) {
    const p = player.position;
    const zone = { label: "New zone", type: zoneTypeAt(p), x: p.x, y: p.y, z: p.z, radius: 150 };
    await insertRow("zone", zone, actorName(player));
    openZone(player, zone.id);
}

function stopEditing(player) {
    const target = editing.get(player.id);
    editing.delete(player.id);
    if (target && target.kind === "car") {
        const row = cars.get(target.id);
        const vehicle = liveCars.get(target.id);
        if (row && vehicle) applyLock(row, vehicle);
    }
    if (target) tick();
}

function npcElements(row) {
    const walk = ["none", ...lists.walkStyles];
    return [
        { label: "Name", rightLabel: menu.escape(row.label), value: { act: "name" }, description: "Rename with /ambience name <text>" },
        { label: "Character", rightLabel: menu.escape(characterLabel(row.model)), value: { act: "character" }, submenu: true, description: "Browse by group. The NPC changes as you scroll." },
        { label: "Animation", rightLabel: menu.escape(row.anim || "none"), value: { act: "anim" }, submenu: true, description: "Stored now; NPCs can't play animations in M2O 1.8.2 yet. Picking one plays it on you." },
        { label: "Loop animation", type: "checkbox", value: !!row.anim_loop, field: "anim_loop" },
        { label: "Walk style", type: "slider", options: walk, value: Math.max(0, walk.indexOf(row.walk_style || "none")), field: "walk_style" },
        { label: "From", type: "slider", min: 0, max: 23, value: row.hour_from, format: "%s:00", field: "hour_from" },
        { label: "Until", type: "slider", min: 1, max: 24, value: row.hour_to, format: "%s:00", field: "hour_to" },
        { label: "Invincible", type: "checkbox", value: !!row.invincible, field: "invincible" },
        { label: "Frozen in place", type: "checkbox", value: !!row.frozen, field: "frozen", description: "Players bump into it but can't push it." },
        { label: "Name tag", type: "checkbox", value: !!row.nametag, field: "nametag" },
        { label: "Enabled", type: "checkbox", value: !!row.enabled, field: "enabled" },
        { label: "Place", type: "separator" },
        { label: "Move here", value: { act: "moveHere" }, description: "Your position and facing." },
        { label: "Turn to face me", value: { act: "faceMe" } },
        { label: "Take me there", value: { act: "goto" } },
        { label: "Animation", type: "separator" },
        { label: "Play it on me", value: { act: "previewAnim" }, disabled: !row.anim },
        { label: "Stop it on me", value: { act: "stopAnim" } },
        { label: "More", type: "separator" },
        { label: "Duplicate here", value: { act: "duplicate" } },
        { label: "Delete", value: { act: "delete" }, submenu: true },
    ];
}

function openNpc(player, id) {
    const row = npcs.get(id);
    if (!row) return core.reply(player, `NPC #${id} is gone.`);
    warnSharedEdit(player, "npc", id);
    editing.set(player.id, { kind: "npc", id });
    tick();
    const data = () => ({ title: `NPC #${row.id}`, subtitle: `${menu.escape(row.label)} · ${hoursText(row)}`, elements: npcElements(row) });
    const handle = open(player, "npc", data(), {
        onChange(p, element) {
            if (!element.field) return;
            applyNpcField(p, row, element);
        },
        async onSubmit(p, element, h) {
            const act = (element.value || {}).act;
            const actor = actorName(p);
            if (act === "name") return core.reply(p, "Type /ambience name <new name>");
            if (act === "character") return openCharacterGroups(p, row, () => h.update(data()));
            if (act === "anim") return openAnimCategories(p, row, () => h.update(data()));
            if (act === "moveHere") {
                setPose(row, p.position, p.rotation);
                saveSoon("npc", row, actor);
                respawn("npc", row.id);
                return core.notify(p, "Moved. Step aside.");
            }
            if (act === "faceMe") return faceMe(p, row, actor);
            if (act === "goto") return gotoPoint(p, row);
            if (act === "previewAnim") return row.anim && p.playAnim(row.anim, !!row.anim_loop);
            if (act === "stopAnim") return p.stopAnim();
            if (act === "duplicate") {
                const copy = { ...row };
                delete copy.id;
                setPose(copy, p.position, p.rotation);
                await insertRow("npc", copy, actor);
                return openNpc(p, copy.id);
            }
            if (act === "delete") return confirmDelete(p, "npc", row);
        },
        onCancel(p, _, h) {
            h.close();
            stopEditing(p);
        },
    });
    editing.get(player.id).refresh = () => handle.isOpen() && handle.update(data());
}

function applyNpcField(player, row, element) {
    const field = element.field;
    if (field === "walk_style") row.walk_style = element.value === 0 ? null : lists.walkStyles[element.value - 1];
    else if (field === "hour_from" || field === "hour_to") row[field] = element.value;
    else row[field] = !!element.value;
    saveSoon("npc", row, actorName(player));
    const npc = liveNpcs.get(row.id);
    if (!npc) return tick();
    try {
        if (field === "invincible") npc.invincible = row.invincible;
        else if (field === "frozen") npc.frozen = row.frozen;
        else if (field === "nametag") npc.setNametagVisible(row.nametag);
        else if (field === "walk_style" || field === "anim_loop") applyBehavior(npc, row);
        else tick();
    } catch (err) {
        respawn("npc", row.id);
    }
}

function faceMe(player, row, actor) {
    const npc = liveNpcs.get(row.id);
    if (!npc) return core.reply(player, "The NPC isn't out right now.");
    const dx = player.position.x - row.x;
    const dy = player.position.y - row.y;
    const length = Math.hypot(dx, dy) || 1;
    npc.direction = new Vector3(dx / length, dy / length, 0);
    const q = npc.rotation;
    setPose(row, row, q);
    saveSoon("npc", row, actor);
}

function gotoPoint(player, row) {
    const vehicle = player.getVehicle();
    const target = new Vector3(row.x + 1.5, row.y, row.z + 0.5);
    if (vehicle) vehicle.position = target;
    else player.position = target;
}

function confirmDelete(player, kind, row) {
    open(player, "confirm", {
        title: `Delete ${KIND_LABEL[kind]} #${row.id}?`,
        subtitle: menu.escape(row.label),
        elements: [
            { label: "No, keep it", value: "no" },
            { label: "Yes, delete it", value: "yes" },
        ],
    }, {
        async onSubmit(p, element, h) {
            h.close();
            if (element.value !== "yes") return;
            await deleteRow(kind, row, actorName(p));
            menu.close(p, RES, kind);
            stopEditing(p);
            core.reply(p, `Deleted #${row.id}.`);
        },
    });
}

// Character picker: hovering a row previews it on the NPC; Enter keeps it, Backspace puts the old one back.
function openCharacterGroups(player, row, done) {
    const groups = groupBy(lists.characters, (c) => c.categoryLabel);
    const original = row.model;
    open(player, "chars", {
        title: "Character",
        subtitle: `Now ${menu.escape(characterLabel(row.model))}`,
        elements: [...groups].map(([label, items]) => ({ label: menu.escape(label), rightLabel: String(items.length), value: label, submenu: true })),
    }, {
        onSubmit(p, element) {
            openCharacterList(p, row, element.value, groups.get(element.value), original, done);
        },
    });
}

function openCharacterList(player, row, label, items, original, done) {
    const preview = (model) => debounced(`chars:${player.id}`, () => {
        if (row.model === model) return;
        row.model = model;
        respawn("npc", row.id);
    });
    open(player, "chars-list", {
        title: menu.escape(label),
        subtitle: "Scroll to preview",
        elements: items.map((c) => ({ label: menu.escape(c.model), rightLabel: `#${c.index}`, value: c.index, selected: c.index === row.model })),
    }, {
        onChange(p, element) {
            preview(element.value);
        },
        onSubmit(p, element) {
            clearTimeout(previewTimers.get(`chars:${p.id}`));
            if (row.model !== element.value) {
                row.model = element.value;
                respawn("npc", row.id);
            }
            saveSoon("npc", row, actorName(p));
            menu.close(p, RES, "chars-list");
            menu.close(p, RES, "chars");
            done();
        },
        onCancel(p, _, h) {
            clearTimeout(previewTimers.get(`chars:${p.id}`));
            h.close();
            if (row.model !== original) {
                row.model = original;
                respawn("npc", row.id);
            }
        },
    });
}

// Animation picker: category -> scene -> clip. Hovering a clip plays it on you.
function openAnimCategories(player, row, done) {
    open(player, "anims", {
        title: "Animation",
        subtitle: `Now ${menu.escape(row.anim || "none")}`,
        description: "Search with /ambience anim <words>",
        elements: [
            { label: "None", value: { clear: true } },
            ...lists.categories.map((c) => ({ label: menu.escape(c.label), rightLabel: String(c.scenes.length), value: { id: c.id }, submenu: true })),
        ],
    }, {
        onSubmit(p, element) {
            const value = element.value || {};
            if (value.clear) {
                row.anim = null;
                saveSoon("npc", row, actorName(p));
                menu.close(p, RES, "anims");
                return done();
            }
            const category = lists.categories.find((c) => c.id === value.id);
            openScenes(p, row, category.label, category.scenes, 0, done);
        },
    });
}

function whereLabel(where) {
    if (where.includes("always")) return "";
    const first = where[0] || "";
    return first.replace(/^place:/, "at ").replace(/^shop:/, "shop ");
}

function openScenes(player, row, title, scenes, page, done) {
    const pages = Math.max(1, Math.ceil(scenes.length / PAGE));
    const slice = scenes.slice(page * PAGE, page * PAGE + PAGE);
    open(player, "anims-scenes", {
        title: menu.escape(title),
        subtitle: `Page ${page + 1} of ${pages}`,
        description: "Grey text: only loaded in that place, or story-only.",
        elements: [
            ...slice.map((s, i) => {
                const where = [...new Set(s.clips.flatMap((c) => c.where))];
                return {
                    label: menu.escape(s.scene.replace(/^sc_/i, "")),
                    rightLabel: menu.escape(whereLabel(where) || `${s.clips.length}`),
                    value: { index: page * PAGE + i },
                    submenu: true,
                };
            }),
            ...(page > 0 ? [{ label: "‹ Previous page", value: { page: page - 1 } }] : []),
            ...(page < pages - 1 ? [{ label: "Next page ›", value: { page: page + 1 } }] : []),
        ],
    }, {
        onSubmit(p, element) {
            const value = element.value || {};
            if (value.page !== undefined) return openScenes(p, row, title, scenes, value.page, done);
            openClips(p, row, scenes[value.index], done);
        },
    });
}

function openClips(player, row, scene, done) {
    const preview = (clip, loop) => debounced(`anim:${player.id}`, () => player.playAnim(clip, loop));
    open(player, "anims-clips", {
        title: menu.escape(scene.scene.replace(/^sc_/i, "")),
        subtitle: "Hover plays it on you",
        elements: scene.clips.map((c) => ({
            label: menu.escape(c.clip),
            rightLabel: menu.escape(c.part || whereLabel(c.where)),
            value: { clip: c.clip, loop: ["stat", "loop", "idle", ""].includes(c.part) },
            selected: c.clip === row.anim,
        })),
    }, {
        onChange(p, element) {
            const value = element.value || {};
            if (value.clip) preview(value.clip, value.loop);
        },
        onSubmit(p, element) {
            const value = element.value || {};
            clearTimeout(previewTimers.get(`anim:${p.id}`));
            p.stopAnim();
            row.anim = value.clip;
            row.anim_loop = value.loop;
            saveSoon("npc", row, actorName(p));
            const npc = liveNpcs.get(row.id);
            if (npc) applyBehavior(npc, row);
            for (const name of ["anims-clips", "anims-scenes", "anims"]) menu.close(p, RES, name);
            done();
        },
        onCancel(p, _, h) {
            clearTimeout(previewTimers.get(`anim:${p.id}`));
            h.close();
            p.stopAnim();
        },
    });
}

function searchAnims(player, words) {
    const terms = String(words).toLowerCase().split(/\s+/).filter(Boolean);
    const hits = [];
    for (const category of lists.categories) {
        for (const scene of category.scenes) {
            const name = scene.scene.toLowerCase();
            if (terms.every((t) => name.includes(t) || category.label.toLowerCase().includes(t))) hits.push(scene);
        }
    }
    if (!hits.length) return core.reply(player, `No animation matches '${words}'.`);
    const target = editing.get(player.id);
    const row = target && target.kind === "npc" ? npcs.get(target.id) : null;
    openScenes(player, row || { anim: null }, `Search: ${words}`, hits.slice(0, 400), 0, () => {
        if (target && target.refresh) target.refresh();
        if (!row) core.reply(player, "Open an NPC first to give it the animation; the search only previewed it.");
    });
}

function carElements(row) {
    return [
        { label: "Name", rightLabel: menu.escape(row.label), value: { act: "name" }, description: "Rename with /ambience name <text>" },
        { label: "Model", rightLabel: menu.escape(row.random_model ? "random" : vehicleLabel(row.model)), value: { act: "model" }, submenu: true, description: "Suggestions for this zone come first. The car changes as you scroll." },
        { label: "Random car for the zone", type: "checkbox", value: !!row.random_model, field: "random_model", description: `Each time it is parked: a car that suits ${menu.escape(zoneText(row))}.` },
        { label: "Locked", type: "checkbox", value: !!row.locked, field: "locked", description: "Unlocked cars can be driven away; a new one appears later." },
        { label: "Enabled", type: "checkbox", value: !!row.enabled, field: "enabled" },
        { label: "Place", type: "separator" },
        { label: "Move here", value: { act: "moveHere" }, description: "Sitting in a car: that car and its spot. On foot: where you stand." },
        { label: "Take me there", value: { act: "goto" } },
        { label: "More", type: "separator" },
        { label: "Delete", value: { act: "delete" }, submenu: true },
    ];
}

function openCar(player, id) {
    const row = cars.get(id);
    if (!row) return core.reply(player, `Car #${id} is gone.`);
    warnSharedEdit(player, "car", id);
    editing.set(player.id, { kind: "car", id });
    tick();
    const data = () => ({ title: `Car #${row.id}`, subtitle: menu.escape(row.label), elements: carElements(row) });
    const handle = open(player, "car", data(), {
        onChange(p, element, h) {
            if (!element.field) return;
            row[element.field] = !!element.value;
            saveSoon("car", row, actorName(p));
            const vehicle = liveCars.get(row.id);
            if (element.field === "locked") return;
            if (element.field === "random_model") return h.update(data());
            tick();
        },
        onSubmit(p, element, h) {
            const act = (element.value || {}).act;
            if (act === "name") return core.reply(p, "Type /ambience name <new name>");
            if (act === "model") return openVehicleGroups(p, row, () => h.update(data()));
            if (act === "moveHere") {
                const own = p.getVehicle();
                if (own) {
                    if (own !== liveCars.get(row.id)) {
                        despawnCar(row.id);
                        adoptVehicle(row, own);
                    }
                    setPose(row, own.position, own.rotation);
                } else {
                    const pos = p.position;
                    setPose(row, { x: pos.x, y: pos.y, z: pos.z + 0.5 }, p.rotation);
                    respawn("car", row.id);
                    const vehicle = liveCars.get(row.id);
                    if (vehicle && !occupied(vehicle)) seatDriver(p, vehicle);
                }
                saveSoon("car", row, actorName(p));
                h.update(data());
                return core.notify(p, own ? "This car is now the parked car." : "Moved.");
            }
            if (act === "goto") return gotoPoint(p, row);
            if (act === "delete") return confirmDelete(p, "car", row);
        },
        onCancel(p, _, h) {
            h.close();
            stopEditing(p);
        },
    });
    editing.get(player.id).refresh = () => handle.isOpen() && handle.update(data());
}

function previewCarModel(row, name) {
    const vehicle = liveCars.get(row.id);
    row.model = name;
    if (vehicle && occupied(vehicle)) {
        // Swapping the model under someone sitting in it leaves them stuck once they get out; it shows
        // as soon as the car is empty.
        pendingModel.set(row.id, name);
        return;
    }
    // Vehicle.setModel takes the model's number; a name throws "expected Number".
    const known = vehicleByName.get(name);
    if (vehicle && known && typeof vehicle.setModel === "function") {
        try {
            if (vehicle.setModel(Number(known.index)) !== false) return;
        } catch (err) {
            // respawn below
        }
    }
    respawn("car", row.id);
}

function openVehicleGroups(player, row, done) {
    const type = zoneTypeAt(row);
    const suggested = suggestedCars(type).map((name) => vehicleByName.get(name));
    const groups = new Map([[`Suggested for ${ZONE_TYPES[type].label}`, suggested], ...groupBy(lists.vehicles, (v) => v.category)]);
    const original = row.model;
    open(player, "cars", {
        title: "Model",
        subtitle: `Now ${menu.escape(vehicleLabel(row.model))}`,
        elements: [...groups].map(([label, items]) => ({ label: menu.escape(label), rightLabel: String(items.length), value: label, submenu: true })),
    }, {
        onSubmit(p, element) {
            const items = groups.get(element.value);
            open(p, "cars-list", {
                title: menu.escape(element.value),
                subtitle: "Scroll to preview",
                elements: items.map((v) => ({ label: menu.escape(v.label), rightLabel: `#${v.index}`, value: v.name, selected: v.name === row.model })),
            }, {
                onChange(p2, e2) {
                    debounced(`cars:${p2.id}`, () => row.model !== e2.value && previewCarModel(row, e2.value));
                },
                onSubmit(p2, e2) {
                    clearTimeout(previewTimers.get(`cars:${p2.id}`));
                    if (row.model !== e2.value) previewCarModel(row, e2.value);
                    if (row.label === vehicleLabel(original)) row.label = vehicleLabel(row.model);
                    row.random_model = false;
                    saveSoon("car", row, actorName(p2));
                    menu.close(p2, RES, "cars-list");
                    menu.close(p2, RES, "cars");
                    done();
                },
                onCancel(p2, _, h2) {
                    clearTimeout(previewTimers.get(`cars:${p2.id}`));
                    h2.close();
                    if (row.model !== original) previewCarModel(row, original);
                },
            });
        },
    });
}

function openZone(player, id) {
    const row = zones.get(id);
    if (!row) return core.reply(player, `Zone #${id} is gone.`);
    warnSharedEdit(player, "zone", id);
    editing.set(player.id, { kind: "zone", id });
    const data = () => {
        const type = ZONE_TYPES[row.type];
        const carNames = suggestedCars(row.type).map(vehicleLabel);
        return {
            title: `Zone #${row.id}`,
            subtitle: menu.escape(row.label),
            description: `${menu.escape(type.hint)}. Cars: ${menu.escape(carNames.join(", "))}.`,
            elements: [
                { label: "Name", rightLabel: menu.escape(row.label), value: { act: "name" }, description: "Rename with /ambience name <text>" },
                { label: "Type", type: "slider", options: ZONE_TYPE_IDS.map((t) => ZONE_TYPES[t].label), value: ZONE_TYPE_IDS.indexOf(row.type), field: "type" },
                { label: "Radius", type: "slider", min: 25, max: 1000, step: 25, value: Math.min(1000, Math.max(25, row.radius)), format: "%s m", field: "radius" },
                { label: "Place", type: "separator" },
                { label: "Centre it here", value: { act: "moveHere" } },
                { label: "Take me there", value: { act: "goto" } },
                { label: "More", type: "separator" },
                { label: "Delete", value: { act: "delete" }, submenu: true },
            ],
        };
    };
    const handle = open(player, "zone", data(), {
        onChange(p, element, h) {
            if (element.field === "type") row.type = ZONE_TYPE_IDS[element.value];
            else if (element.field === "radius") row.radius = element.value;
            else return;
            saveSoon("zone", row, actorName(p));
            if (element.field === "type") h.update(data());
        },
        onSubmit(p, element, h) {
            const act = (element.value || {}).act;
            if (act === "name") return core.reply(p, "Type /ambience name <new name>");
            if (act === "moveHere") {
                setPose(row, p.position, null);
                saveSoon("zone", row, actorName(p));
                h.update(data());
                return core.notify(p, "Zone centred here.");
            }
            if (act === "goto") return gotoPoint(p, row);
            if (act === "delete") return confirmDelete(p, "zone", row);
        },
        onCancel(p, _, h) {
            h.close();
            stopEditing(p);
        },
    });
    editing.get(player.id).refresh = () => handle.isOpen() && handle.update(data());
}

function rename(player, text) {
    const target = editing.get(player.id);
    if (!target) return core.reply(player, "Open an NPC, car or zone in /ambience first.");
    const row = tableOf(target.kind).rows.get(target.id);
    if (!row) return core.reply(player, "That entry is gone.");
    const label = String(text || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, LABEL_MAX);
    if (!label) return core.reply(player, "Usage: /ambience name <text>");
    row.label = label;
    saveSoon(target.kind, row, actorName(player));
    if (target.kind === "npc") respawn("npc", row.id);
    if (target.refresh) target.refresh();
    core.reply(player, `Renamed to ${label}.`);
}

// --- Lifecycle -------------------------------------------------------------------------------------

async function reload() {
    await flushSaves();
    for (const id of [...liveNpcs.keys()]) despawnNpc(id);
    for (const id of [...liveCars.keys()]) despawnCar(id);
    loadLists();
    await loadAll();
    failedAt.clear();
    capWarned = false;
    tick();
}

function registerCommands() {
    core.registerCommand(RES, "ambience", {
        permission: PERMISSION,
        help: "Place NPCs and parked cars. /ambience [name <text> | anim <words> | reload]",
        args: [
            { name: "action", type: "string", optional: true, choices: ["name", "anim", "reload"] },
            { name: "text", type: "rest", optional: true },
        ],
        async handler(player, { action, text }) {
            if (!action) return openMain(player);
            if (action === "name") return rename(player, text);
            if (action === "anim") return text ? searchAnims(player, text) : core.reply(player, "Usage: /ambience anim <words>");
            if (action === "reload") {
                await reload();
                core.reply(player, `Reloaded ${npcs.size} NPCs and ${cars.size} parked cars.`);
            }
        },
    });
}

const api = {
    counts: () => ({ npcs: npcs.size, cars: cars.size, zones: zones.size, liveNpcs: liveNpcs.size, liveCars: liveCars.size, takenCars: takenCars.length }),
    zoneAt: (position) => {
        const zone = zoneAt(position);
        return zone ? { id: zone.id, label: zone.label, type: zone.type } : null;
    },
    tick,
    limits,
};

Exports.register("ambience", api);

Events.on("playerDisconnect", (player) => {
    editing.delete(player.id);
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(async () => {
            loadLists();
            await loadAll();
            registerCommands();
            ticker = setInterval(tick, TICK_MS);
            tick();
            core.log(RES, `ready: ${npcs.size} NPCs, ${cars.size} parked cars, ${zones.size} zones; ${lists.characters.length} characters, ${lists.categories.reduce((n, c) => n + c.scenes.length, 0)} animation scenes`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) return;
    clearInterval(ticker);
    flushSaves();
    for (const timer of previewTimers.values()) clearTimeout(timer);
    for (const id of [...liveNpcs.keys()]) despawnNpc(id);
    for (const id of [...liveCars.keys()]) despawnCar(id);
    for (const taken of takenCars.splice(0)) safeDestroy(taken.vehicle);
    editing.clear();
});
