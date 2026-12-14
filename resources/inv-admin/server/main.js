const RES = "inv-admin";
const NEAR_VEHICLE_M = 6;
const GROUND_PROBE_TIMEOUT_MS = 4000;

const core = Exports.get("inv-core", "core");

// Weapon ids verified in this M2O build (m2o-demo). Firearm ids are still to be confirmed in game with /weaponid.
const WEAPONS = {
    sicily_grenade: 7,
    stielhandgranate: 16,
    bazooka: 19,
    grenade: 20,
    molotov: 21,
    knife: 22,
    knuckleduster: 23,
    wrench: 24,
    pipe: 25,
    chopper: 26,
    crowbar: 27,
    baton: 28,
    bottle: 29,
    torch: 30,
    bat: 32,
    cue: 33,
    shovel: 34,
};

const lastWaypoint = new Map();
// The last /car per player: spawning again from inside it swaps the car instead of stacking a second one.
const spawnedBy = new Map();
const frozen = new Set();

// World.players / World.vehicles are engine collections with .filter() but no iterator: copy them into real arrays.
function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function spawnedVehicles() {
    return World.vehicles ? World.vehicles.filter(() => true) : [];
}

function vehicles() {
    try {
        return Exports.get("inv-vehicles", "vehicles");
    } catch (err) {
        return null;
    }
}

// M2O keeps the engine on the server: a car nobody starts never drives.
function seatAndStart(player, vehicle) {
    const engines = vehicles();
    if (engines) return engines.seatDriver(player, vehicle);
    const seated = player.putInVehicle(vehicle, 0);
    if (seated) vehicle.setEngine(true);
    return seated;
}

function inventory() {
    try {
        return Exports.get("inv-inventory", "inventory");
    } catch (err) {
        return null;
    }
}

function actorOf(player) {
    return `account:${core.getAccountId(player)}`;
}

function fmt(v) {
    return `${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)}`;
}

function teleport(player, x, y, z) {
    const vehicle = player.getVehicle();
    if (vehicle) vehicle.position = new Vector3(x, y, z);
    else player.position = new Vector3(x, y, z);
}

function nearbyVehicle(player) {
    const own = player.getVehicle();
    if (own) return own;
    const p = player.position;
    let best = null;
    for (const vehicle of spawnedVehicles()) {
        const d = core.distance(vehicle.position, p);
        if (d <= NEAR_VEHICLE_M && (!best || d < best.d)) best = { vehicle, d };
    }
    return best ? best.vehicle : null;
}

// setFuel reaches only the copies of a car that exist right now, so repeat it once the spawner has streamed it in.
const FULL_TANK = 1000;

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
    setTimeout(fill, 4000);
}

function weaponId(token) {
    const asNumber = Number(token);
    if (Number.isInteger(asNumber) && asNumber > 0) return asNumber;
    return WEAPONS[String(token).toLowerCase()] || null;
}

function setFrozen(player, value) {
    if (value) frozen.add(player.id);
    else frozen.delete(player.id);
    player.emit("inv-admin:freeze", JSON.stringify({ frozen: value }));
}

function register(name, definition) {
    core.registerCommand(RES, name, definition);
}

function registerCommands() {
    register("tp", {
        permission: "staff.teleport",
        help: "Teleport to coordinates",
        args: [
            { name: "x", type: "number" },
            { name: "y", type: "number" },
            { name: "z", type: "number" },
        ],
        handler(player, { x, y, z }) {
            teleport(player, x, y, z);
        },
    });

    register("tpm", {
        permission: "staff.teleport",
        help: "Teleport to your map waypoint",
        async handler(player) {
            const waypoint = lastWaypoint.get(player.id);
            if (!waypoint) {
                core.reply(player, "Set a waypoint on the map first.");
                return;
            }
            let z = null;
            try {
                const answer = await core.request(player, "inv-admin:groundAt", waypoint, GROUND_PROBE_TIMEOUT_MS);
                z = answer && Number.isFinite(answer.z) ? answer.z : null;
            } catch (err) {
                z = null;
            }
            if (z === null) {
                core.reply(player, "Couldn't find the ground there (area not streamed yet?). Try /tp with a height.");
                return;
            }
            teleport(player, waypoint.x, waypoint.y, z + 1);
        },
    });

    register("goto", {
        permission: "staff.teleport",
        help: "Go to a player",
        args: [{ name: "player", type: "player" }],
        handler(player, { player: target }) {
            const p = target.position;
            if (player.setVirtualWorld) player.setVirtualWorld(target.virtualWorld || 0);
            teleport(player, p.x + 1, p.y, p.z);
        },
    });

    register("bring", {
        permission: "staff.teleport",
        help: "Bring a player to you",
        args: [{ name: "player", type: "player" }],
        handler(player, { player: target }) {
            const p = player.position;
            if (target.setVirtualWorld) target.setVirtualWorld(player.virtualWorld || 0);
            teleport(target, p.x + 1, p.y, p.z);
            core.notify(target, "A staff member brought you here.");
        },
    });

    register("coords", {
        permission: "staff.see",
        help: "Show your position",
        handler(player) {
            const message = `${fmt(player.position)}  world ${player.virtualWorld || 0}`;
            core.reply(player, message);
            core.log(RES, `${core.getSession(player).name} coords: ${message}`);
        },
    });

    register("players", {
        permission: "staff.see",
        help: "List online players",
        handler(player) {
            for (const other of onlinePlayers()) {
                const session = core.getSession(other);
                core.reply(player, `${other.id}  ${other.nickname}  ${session ? session.group : "loading"}  ${other.ping}ms  ${session ? session.accountId.slice(0, 8) : ""}`);
            }
        },
    });

    register("announce", {
        permission: "staff.announce",
        help: "Message every player",
        args: [{ name: "text", type: "rest" }],
        handler(player, { text }) {
            Chat.sendToAll(`[Announcement] ${text}`);
        },
    });

    register("car", {
        permission: "staff.vehicle",
        help: "Spawn a car by model id or name",
        args: [{ name: "model", type: "string" }],
        handler(player, { model }) {
            const current = player.getVehicle();
            const previous = spawnedBy.get(player.id);
            const replacing = current && current === previous;
            const from = current || player;
            const position = from.position;
            const rotation = from.rotation;
            const asNumber = Number(model);
            const vehicle = Vehicle.spawn(Number.isInteger(asNumber) ? asNumber : model, new Vector3(position.x, position.y, position.z + (current ? 0 : 0.5)), rotation);
            if (replacing) previous.destroy();
            if (player.virtualWorld) vehicle.setVirtualWorld(player.virtualWorld);
            fillTank(vehicle);
            spawnedBy.set(player.id, vehicle);
            const seated = seatAndStart(player, vehicle);
            core.reply(player, `Spawned vehicle ${vehicle.id} (model ${vehicle.model}), tank full.${seated ? "" : " Couldn't seat you; it's where you stand."}`);
        },
    });

    register("dv", {
        permission: "staff.vehicle",
        help: "Delete your car or the nearest one",
        aliases: ["cardel"],
        handler(player) {
            const vehicle = nearbyVehicle(player);
            if (!vehicle) {
                core.reply(player, `No car within ${NEAR_VEHICLE_M} m.`);
                return;
            }
            const id = vehicle.id;
            vehicle.destroy();
            core.reply(player, `Deleted vehicle ${id}.`);
        },
    });

    register("fix", {
        permission: "staff.vehicle",
        help: "Repair your car or the nearest one",
        aliases: ["repair"],
        handler(player) {
            const vehicle = nearbyVehicle(player);
            if (!vehicle) {
                core.reply(player, `No car within ${NEAR_VEHICLE_M} m.`);
                return;
            }
            vehicle.repair();
            core.reply(player, `Repaired vehicle ${vehicle.id}.`);
        },
    });

    register("refuel", {
        permission: "staff.vehicle",
        help: "Fill the tank of your car or the nearest one",
        handler(player) {
            const vehicle = nearbyVehicle(player);
            if (!vehicle) {
                core.reply(player, `No car within ${NEAR_VEHICLE_M} m.`);
                return;
            }
            fillTank(vehicle);
            core.reply(player, `Filled vehicle ${vehicle.id}.`);
        },
    });

    register("heal", {
        permission: "staff.player",
        help: "Restore health (yours or a player's); also revives",
        aliases: ["revive"],
        args: [{ name: "player", type: "player", optional: true }],
        handler(player, { player: target }) {
            const who = target || player;
            who.restoreHealth();
            if (who !== player) core.notify(who, "A staff member patched you up.");
        },
    });

    register("kill", {
        permission: "staff.player",
        help: "Kill a player",
        args: [{ name: "player", type: "player" }],
        handler(player, { player: target }) {
            target.kill();
        },
    });

    register("freeze", {
        permission: "staff.player",
        help: "Freeze or unfreeze a player's controls",
        args: [{ name: "player", type: "player" }],
        handler(player, { player: target }) {
            const value = !frozen.has(target.id);
            setFrozen(target, value);
            core.reply(player, `${target.nickname} ${value ? "frozen" : "unfrozen"}.`);
        },
    });

    register("setdim", {
        permission: "staff.player",
        help: "Move a player to a virtual world (0 = the shared city)",
        aliases: ["setworld"],
        args: [
            { name: "player", type: "player" },
            { name: "world", type: "int" },
        ],
        handler(player, { player: target, world }) {
            if (world < 0) {
                core.reply(player, "World must be 0 or more.");
                return;
            }
            target.setVirtualWorld(world);
            core.reply(player, `${target.nickname} is in world ${world}.`);
        },
    });

    register("giveitem", {
        permission: "staff.items",
        help: "Put an item in a player's pockets",
        args: [
            { name: "player", type: "player" },
            { name: "item", type: "string" },
            { name: "count", type: "int", optional: true },
        ],
        async handler(player, { player: target, item, count = 1 }) {
            const inv = inventory();
            const pocket = inv && inv.pocketOf(target);
            if (!pocket) {
                core.reply(player, inv ? "That player has no pockets yet." : "inv-inventory is not running.");
                return;
            }
            if (!inv.isItem(item) || count < 1) {
                core.reply(player, `Unknown item '${item}'. Items: ${Object.keys(inv.items()).join(", ")}`);
                return;
            }
            const refusal = await inv.add(pocket, item, count, { reason: "staff giveitem", actor: actorOf(player) });
            core.reply(player, refusal ? `Didn't fit: ${refusal}.` : `Gave ${count} x ${item} to ${target.nickname}.`);
        },
    });

    register("takeitem", {
        permission: "staff.items",
        help: "Take an item from a player's pockets",
        args: [
            { name: "player", type: "player" },
            { name: "item", type: "string" },
            { name: "count", type: "int", optional: true },
        ],
        async handler(player, { player: target, item, count = 1 }) {
            const inv = inventory();
            const pocket = inv && inv.pocketOf(target);
            if (!pocket) {
                core.reply(player, inv ? "That player has no pockets yet." : "inv-inventory is not running.");
                return;
            }
            if (!inv.isItem(item) || count < 1) {
                core.reply(player, `Unknown item '${item}'.`);
                return;
            }
            const ok = await inv.remove(pocket, item, count, { reason: "staff takeitem", actor: actorOf(player) });
            core.reply(player, ok ? `Took ${count} x ${item} from ${target.nickname}.` : "They don't have that many.");
        },
    });

    register("clearinv", {
        permission: "staff.items",
        help: "Empty a player's pockets",
        aliases: ["clearinventory"],
        args: [{ name: "player", type: "player" }],
        async handler(player, { player: target }) {
            const inv = inventory();
            const pocket = inv && inv.pocketOf(target);
            if (!pocket) {
                core.reply(player, "No pockets to clear.");
                return;
            }
            await inv.clear(pocket, { reason: "staff clearinv", actor: actorOf(player) });
            core.reply(player, `Emptied ${target.nickname}'s pockets.`);
        },
    });

    register("pockets", {
        permission: "staff.items",
        help: "List what a player carries",
        args: [{ name: "player", type: "player" }],
        async handler(player, { player: target }) {
            const inv = inventory();
            const pocket = inv && inv.pocketOf(target);
            if (!pocket) {
                core.reply(player, "No pockets.");
                return;
            }
            const items = await inv.getItems(pocket);
            core.reply(player, items.length ? items.map((i) => `${i.count} x ${i.item}`).join(", ") : "Empty pockets.");
        },
    });

    register("givemoney", {
        permission: "staff.money",
        help: "Give money (cash, bank or dirty)",
        args: [
            { name: "player", type: "player" },
            { name: "account", type: "string", choices: core.money.accounts },
            { name: "amount", type: "money" },
        ],
        async handler(player, { player: target, account, amount }) {
            const owner = core.ownerOf(target);
            if (!owner) {
                core.reply(player, "That player has no character yet.");
                return;
            }
            const balance = await core.money.add(owner, account, amount, "staff givemoney", actorOf(player));
            core.reply(player, `${target.nickname} ${account}: ${core.money.format(balance)}.`);
        },
    });

    register("takemoney", {
        permission: "staff.money",
        help: "Take money (cash, bank or dirty)",
        args: [
            { name: "player", type: "player" },
            { name: "account", type: "string", choices: core.money.accounts },
            { name: "amount", type: "money" },
        ],
        async handler(player, { player: target, account, amount }) {
            const owner = core.ownerOf(target);
            const ok = owner && (await core.money.remove(owner, account, amount, "staff takemoney", actorOf(player)));
            core.reply(player, ok ? `Took ${core.money.format(amount)} ${account} from ${target.nickname}.` : "Not enough money there.");
        },
    });

    register("balance", {
        permission: "staff.money",
        help: "Show a player's money",
        args: [{ name: "player", type: "player" }],
        async handler(player, { player: target }) {
            const owner = core.ownerOf(target);
            if (!owner) {
                core.reply(player, "That player has no character yet.");
                return;
            }
            const all = await core.money.getAll(owner);
            core.reply(player, Object.entries(all).map(([account, cents]) => `${account} ${core.money.format(cents)}`).join(", "));
        },
    });

    register("giveweapon", {
        permission: "staff.weapons",
        help: "Give a weapon (id or name) with ammo",
        args: [
            { name: "player", type: "player" },
            { name: "weapon", type: "string" },
            { name: "ammo", type: "int", optional: true },
        ],
        handler(player, { player: target, weapon, ammo = 0 }) {
            const id = weaponId(weapon);
            if (!id) {
                core.reply(player, `Unknown weapon. Names: ${Object.keys(WEAPONS).join(", ")}, or a number.`);
                return;
            }
            target.giveWeapon(id, Math.max(0, ammo), true);
            core.reply(player, `Gave weapon ${id} to ${target.nickname}.`);
        },
    });

    register("takeweapons", {
        permission: "staff.weapons",
        help: "Remove all of a player's weapons",
        aliases: ["clearloadout"],
        args: [{ name: "player", type: "player" }],
        handler(player, { player: target }) {
            const weapons = target.getWeapons() || [];
            for (const weapon of weapons) target.removeWeapon(typeof weapon === "number" ? weapon : weapon.id);
            core.reply(player, `Removed ${weapons.length} weapon(s) from ${target.nickname}.`);
        },
    });

    register("handprop", {
        permission: "staff.player",
        help: "Hold props to find their ids: /handprop <right> [left], /handprop mouth <id>, /handprop off",
        args: [
            { name: "first", type: "string" },
            { name: "second", type: "string", optional: true },
        ],
        handler(player, { first, second }) {
            if (first === "off") {
                player.clearHandModels();
                return core.reply(player, "Props cleared.");
            }
            if (first === "mouth") {
                const id = Number(second);
                if (!Number.isInteger(id)) return core.reply(player, "Usage: /handprop mouth <id>");
                player.modelToMouth(id);
                return core.reply(player, `Mouth prop ${id}.`);
            }
            const right = Number(first);
            const left = second === undefined ? 0 : Number(second);
            if (!Number.isInteger(right) || !Number.isInteger(left)) return core.reply(player, "Usage: /handprop <right> [left]");
            player.modelToHands(true, left, right);
            core.reply(player, `Right hand ${right}, left hand ${left}. Unknown ids show nothing.`);
        },
    });

    register("weaponid", {
        permission: "staff.weapons",
        help: "Show the id of the weapon in your hands",
        handler(player) {
            core.reply(player, `Weapon in hand: ${player.getCurrentWeapon()}`);
        },
    });
}

Events.on("playerWaypointSet", (player, x, y) => {
    lastWaypoint.set(player.id, { x, y });
});

Events.on("playerWaypointCleared", (player) => {
    lastWaypoint.delete(player.id);
});

Events.on("playerDisconnect", (player) => {
    spawnedBy.delete(player.id);
    lastWaypoint.delete(player.id);
    frozen.delete(player.id);
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    registerCommands();
    core.log(RES, "ready");
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) return;
    for (const player of onlinePlayers()) if (frozen.has(player.id)) setFrozen(player, false);
});
