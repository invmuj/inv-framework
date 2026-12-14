const RES = "inv-inventory";
const GIVE_RANGE_M = 3;
const DROP_MERGE_M = 2;
const DROP_USE_RANGE_M = 3;
const DROP_EXPIRE_MS = 15 * 60000;
const MAX_DROPS = 100;
const POCKET = { label: "Pockets", slots: 12, maxWeight: 5000 };
const STASH_DEFAULT = { slots: 40, maxWeight: 50000 };
const DROP = { label: "On the ground", slots: 20, maxWeight: Infinity };
const CONTAINER_PATTERN = /^[a-z]+:[A-Za-z0-9:_-]{1,56}$/;

const db = Exports.get("inv-data", "db");
const core = Exports.get("inv-core", "core");
const world = Exports.get("inv-world", "world");

// Server-only catalogue: players see an item when they hold it, not the whole list.
// Weights in grams. heal is percent of full health.
const ITEMS = {
    cigarettes: { label: "Pack of cigarettes", weight: 30 },
    cigarette_carton: { label: "Carton of cigarettes", weight: 300 },
    cigar: { label: "Cigar", weight: 15 },
    matches: { label: "Book of matches", weight: 10 },
    lighter: { label: "Lighter", weight: 40 },
    sandwich: { label: "Sandwich", weight: 200, heal: 20 },
    hot_dog: { label: "Hot dog", weight: 150, heal: 15 },
    coffee: { label: "Cup of coffee", weight: 300, heal: 5 },
    beer: { label: "Bottle of beer", weight: 400, heal: 5 },
    whiskey: { label: "Bottle of whiskey", weight: 900 },
    bandage: { label: "Bandage", weight: 50, heal: 25 },
    lockpick: { label: "Lockpick", weight: 30 },
    newspaper: { label: "Newspaper", weight: 150 },
    playing_cards: { label: "Deck of cards", weight: 100 },
    dice: { label: "Pair of dice", weight: 20 },
    wristwatch: { label: "Wristwatch", weight: 60 },
    gold_ring: { label: "Gold ring", weight: 10 },
    pearl_necklace: { label: "Pearl necklace", weight: 50 },
    liquor_case: { label: "Case of liquor", weight: 12000 },
    // Really about 15 kg full; kept under the pocket limit so a can can be carried at all until trunks exist.
    gas_can: { label: "Can of gasoline (5 gal)", weight: 4500 },
    gas_can_empty: { label: "Empty gas can", weight: 1000 },
};

const MIGRATIONS = [
    {
        id: "001_items",
        up: [
            `CREATE TABLE IF NOT EXISTS inv_items (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                container VARCHAR(64) NOT NULL,
                item VARCHAR(32) NOT NULL,
                count INT NOT NULL,
                KEY inv_items_container (container),
                CONSTRAINT inv_items_positive CHECK (count > 0)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS inv_item_log (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                from_container VARCHAR(64) NULL,
                to_container VARCHAR(64) NULL,
                item VARCHAR(32) NOT NULL,
                count INT NOT NULL,
                reason VARCHAR(128) NOT NULL,
                actor VARCHAR(64) NULL,
                KEY inv_item_log_from (from_container, at),
                KEY inv_item_log_to (to_container, at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
];

// --- Containers ------------------------------------------------------------------------------------

const containerTypes = new Map();
const stashes = new Map();
const drops = new Map();
let dropSeq = 0;

containerTypes.set("pocket", {
    resource: RES,
    describe: () => POCKET,
    canAccess: (player, id) => core.ownerOf(player) === id,
});
containerTypes.set("stash", {
    resource: RES,
    describe: (id) => {
        const stash = stashes.get(id);
        return stash ? { label: stash.label, slots: stash.slots, maxWeight: stash.maxWeight } : null;
    },
    canAccess: (player, id) => {
        const stash = stashes.get(id);
        if (!stash) return false;
        if (stash.position && core.distance(player.position, stash.position) > (stash.range || 3)) return false;
        return stash.canAccess ? stash.canAccess(player) : true;
    },
});
containerTypes.set("drop", {
    resource: RES,
    describe: (id) => (drops.has(id) ? DROP : null),
    canAccess: (player, id) => {
        const drop = drops.get(id);
        return !!drop && core.distance(player.position, drop.position) <= DROP_USE_RANGE_M;
    },
});

// World.players / World.vehicles are engine collections with .filter() but no iterator: copy them into real arrays.
function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function splitContainer(container) {
    if (typeof container !== "string" || !CONTAINER_PATTERN.test(container)) throw new Error(`invalid container '${container}'`);
    const index = container.indexOf(":");
    return { type: container.slice(0, index), id: container.slice(index + 1) };
}

function describe(container) {
    const { type, id } = splitContainer(container);
    const definition = containerTypes.get(type);
    const description = definition ? definition.describe(id) : null;
    if (!description) throw new Error(`unknown container '${container}'`);
    return description;
}

function safeDescribe(container) {
    try {
        return describe(container);
    } catch (err) {
        return null;
    }
}

function canAccess(player, container) {
    const { type, id } = splitContainer(container);
    const definition = containerTypes.get(type);
    return !!definition && definition.canAccess(player, id);
}

function pocketOf(player) {
    const owner = core.ownerOf(player);
    return owner ? `pocket:${owner}` : null;
}

// --- Storage (all changes in one transaction plus a log row) -----------------------------------------

function checkItem(item) {
    if (!ITEMS[item]) throw new Error(`unknown item '${item}'`);
}

function checkCount(count) {
    if (!Number.isSafeInteger(count) || count <= 0 || count > 1000000) throw new Error(`invalid count '${count}'`);
}

async function lockRows(tx, containers) {
    const sorted = [...new Set(containers)].sort();
    const rows = new Map(sorted.map((c) => [c, []]));
    for (const container of sorted) {
        rows.set(container, await tx.query("SELECT id, item, count FROM inv_items WHERE container = ? FOR UPDATE", [container]));
    }
    return rows;
}

function weightOf(rows) {
    return rows.reduce((total, row) => total + ITEMS[row.item].weight * row.count, 0);
}

function fits(rows, description, item, count) {
    const hasRow = rows.some((row) => row.item === item);
    if (!hasRow && rows.length >= description.slots) return "no free slot";
    if (weightOf(rows) + ITEMS[item].weight * count > description.maxWeight) return "too heavy";
    return null;
}

async function putRows(tx, container, rows, item, count) {
    const row = rows.find((r) => r.item === item);
    if (row) {
        await tx.execute("UPDATE inv_items SET count = count + ? WHERE id = ?", [count, row.id]);
        row.count += count;
    } else {
        const { insertId } = await tx.execute("INSERT INTO inv_items (container, item, count) VALUES (?, ?, ?)", [container, item, count]);
        rows.push({ id: insertId, item, count });
    }
}

async function takeRows(tx, rows, item, count) {
    const row = rows.find((r) => r.item === item);
    if (!row || row.count < count) return false;
    if (row.count === count) {
        await tx.execute("DELETE FROM inv_items WHERE id = ?", [row.id]);
        rows.splice(rows.indexOf(row), 1);
    } else {
        await tx.execute("UPDATE inv_items SET count = count - ? WHERE id = ?", [count, row.id]);
        row.count -= count;
    }
    return true;
}

async function logMove(tx, from, to, item, count, reason, actor) {
    await tx.execute(
        "INSERT INTO inv_item_log (from_container, to_container, item, count, reason, actor) VALUES (?, ?, ?, ?, ?, ?)",
        [from || null, to || null, item, count, String(reason).slice(0, 128), actor || null]
    );
}

function changed(...containers) {
    for (const container of containers) {
        if (!container) continue;
        Events.emit("inv-inventory:changed", container);
        refreshViewers(container);
        if (container.startsWith("drop:")) removeDropIfEmpty(container.slice(5));
    }
}

function removeDropIfEmpty(id) {
    const drop = drops.get(id);
    if (!drop) return;
    db.one("SELECT COUNT(*) AS n FROM inv_items WHERE container = ?", [`drop:${id}`])
        .then((row) => (row && Number(row.n) === 0 && drops.has(id) ? expireDrop(drop) : null))
        .catch((err) => core.log(RES, `drop check failed: ${err.message}`, "warn"));
}

const inventory = {
    isItem: (item) => Object.prototype.hasOwnProperty.call(ITEMS, item),

    items: () => Object.fromEntries(Object.entries(ITEMS).map(([name, def]) => [name, { label: def.label, weight: def.weight }])),

    async getItems(container) {
        splitContainer(container);
        const rows = await db.query("SELECT item, count FROM inv_items WHERE container = ? ORDER BY item", [container]);
        return rows.filter((row) => ITEMS[row.item]).map((row) => ({ item: row.item, label: ITEMS[row.item].label, count: row.count, weight: ITEMS[row.item].weight }));
    },

    async count(container, item) {
        checkItem(item);
        const row = await db.one("SELECT SUM(count) AS n FROM inv_items WHERE container = ? AND item = ?", [container, item]);
        return row && row.n ? Number(row.n) : 0;
    },

    // Returns null when added, or the reason it didn't fit.
    async add(container, item, count, { reason, actor } = {}) {
        checkItem(item);
        checkCount(count);
        if (!reason) throw new Error("item changes need a reason");
        const description = describe(container);
        const refusal = await db.transaction(async (tx) => {
            const rows = (await lockRows(tx, [container])).get(container);
            const why = fits(rows, description, item, count);
            if (why) return why;
            await putRows(tx, container, rows, item, count);
            await logMove(tx, null, container, item, count, reason, actor);
            return null;
        });
        if (!refusal) changed(container);
        return refusal;
    },

    async remove(container, item, count, { reason, actor } = {}) {
        checkItem(item);
        checkCount(count);
        if (!reason) throw new Error("item changes need a reason");
        splitContainer(container);
        const ok = await db.transaction(async (tx) => {
            const rows = (await lockRows(tx, [container])).get(container);
            if (!(await takeRows(tx, rows, item, count))) return false;
            await logMove(tx, container, null, item, count, reason, actor);
            return true;
        });
        if (ok) changed(container);
        return ok;
    },

    // Returns null when moved, or why not.
    async move(from, to, item, count, { reason, actor } = {}) {
        checkItem(item);
        checkCount(count);
        if (from === to) return "same container";
        const description = describe(to);
        splitContainer(from);
        const refusal = await db.transaction(async (tx) => {
            const rows = await lockRows(tx, [from, to]);
            const why = fits(rows.get(to), description, item, count);
            if (why) return why;
            if (!(await takeRows(tx, rows.get(from), item, count))) return "not enough";
            await putRows(tx, to, rows.get(to), item, count);
            await logMove(tx, from, to, item, count, reason || "move", actor);
            return null;
        });
        if (!refusal) changed(from, to);
        return refusal;
    },

    async clear(container, { reason, actor } = {}) {
        splitContainer(container);
        await db.transaction(async (tx) => {
            const rows = (await lockRows(tx, [container])).get(container);
            for (const row of rows) await logMove(tx, container, null, row.item, row.count, reason || "cleared", actor);
            await tx.execute("DELETE FROM inv_items WHERE container = ?", [container]);
        });
        changed(container);
    },

    pocketOf,
    canAccess,

    registerContainerType(resource, type, definition) {
        if (containerTypes.has(type) && containerTypes.get(type).resource !== resource) throw new Error(`container type '${type}' is taken`);
        containerTypes.set(type, { resource, ...definition });
    },

    registerStash(resource, id, options) {
        stashes.set(id, { resource, label: options.label || "Stash", slots: options.slots || STASH_DEFAULT.slots, maxWeight: options.maxWeight || STASH_DEFAULT.maxWeight, canAccess: options.canAccess, position: options.position, range: options.range });
        return `stash:${id}`;
    },

    registerUsable(resource, item, handler) {
        checkItem(item);
        usables.set(item, { resource, handler });
    },

    async openContainer(player, container) {
        if (!canAccess(player, container)) return false;
        views.set(player.id, { other: container });
        await sendView(player);
        return true;
    },
};

// --- Using items -----------------------------------------------------------------------------------

const usables = new Map();
const observedMaxHealth = new Map();

function maxHealthOf(player) {
    const current = player.getHealth();
    const max = Math.max(observedMaxHealth.get(player.id) || 100, current);
    observedMaxHealth.set(player.id, max);
    return max;
}

function heal(player, percent) {
    const max = maxHealthOf(player);
    player.setHealth(Math.min(max, player.getHealth() + Math.round((max * percent) / 100)));
}

async function useItem(player, item) {
    const pocket = pocketOf(player);
    if (!pocket || !ITEMS[item]) return;
    const custom = usables.get(item);
    const healing = ITEMS[item].heal;
    if (!custom && !healing) {
        core.notify(player, "You can't use that.");
        return;
    }
    const actor = `account:${core.getAccountId(player)}`;
    if (!(await inventory.remove(pocket, item, 1, { reason: "used", actor }))) return;
    try {
        if (custom) {
            const consumed = await custom.handler(player, item);
            if (consumed === false) await inventory.add(pocket, item, 1, { reason: "use refunded", actor });
        } else {
            heal(player, healing);
            core.notify(player, `${ITEMS[item].label}: you feel better.`);
        }
    } catch (err) {
        await inventory.add(pocket, item, 1, { reason: "use failed, refunded", actor });
        throw err;
    }
}

// --- Drops -----------------------------------------------------------------------------------------

function nearestDrop(position) {
    let best = null;
    for (const drop of drops.values()) {
        const d = core.distance(position, drop.position);
        if (d <= DROP_MERGE_M && (!best || d < best.d)) best = { drop, d };
    }
    return best ? best.drop : null;
}

function createDrop(position) {
    const id = String(++dropSeq);
    const drop = { id, position: { x: position.x, y: position.y, z: position.z }, expires: Date.now() + DROP_EXPIRE_MS, place: null };
    drops.set(id, drop);
    drop.place = world.place(RES, {
        position: drop.position,
        radius: 1.5,
        label: { text: "Something on the ground", height: 0.4, fontSize: 12, drawDistance: 10 },
        onUse: (player) => inventory.openContainer(player, `drop:${id}`),
    });
    return drop;
}

async function expireDrop(drop) {
    if (!drops.has(drop.id)) return;
    const container = `drop:${drop.id}`;
    for (const view of views.values()) if (view.other === container) view.other = null;
    if (drop.place) drop.place.destroy();
    const leftovers = await db.query("SELECT item, count FROM inv_items WHERE container = ?", [container]);
    if (leftovers.length > 0) {
        await db.transaction(async (tx) => {
            for (const row of leftovers) await logMove(tx, container, null, row.item, row.count, "drop expired", RES);
            await tx.execute("DELETE FROM inv_items WHERE container = ?", [container]);
        });
    }
    drops.delete(drop.id);
    for (const player of onlinePlayers()) if (views.has(player.id)) sendView(player).catch(() => {});
}

async function sweepDrops() {
    const now = Date.now();
    for (const drop of [...drops.values()]) if (drop.expires <= now) await expireDrop(drop);
    for (const drop of [...drops.values()]) removeDropIfEmpty(drop.id);
}

// --- Player views (the UI only shows what the server sends) ------------------------------------------

const views = new Map();

async function snapshot(container) {
    const description = describe(container);
    const items = await inventory.getItems(container);
    const weight = items.reduce((total, entry) => total + entry.weight * entry.count, 0);
    return {
        label: description.label,
        slots: description.slots,
        maxWeight: Number.isFinite(description.maxWeight) ? description.maxWeight : null,
        weight,
        items: items.map(({ item, label, count, weight: unit }) => ({ item, label, count, weight: unit, usable: usables.has(item) || !!ITEMS[item].heal })),
    };
}

async function sendView(player) {
    const pocket = pocketOf(player);
    if (!pocket) {
        core.notify(player, "Pick a character first.");
        return;
    }
    const view = views.get(player.id) || { other: null };
    views.set(player.id, view);
    if (view.other && (!canAccess(player, view.other) || !safeDescribe(view.other))) view.other = null;
    const payload = { pocket: await snapshot(pocket), other: view.other ? await snapshot(view.other) : null };
    player.emit("inv-inventory:show", JSON.stringify(payload));
}

function refreshViewers(container) {
    for (const [playerId, view] of views) {
        const player = onlinePlayers().find((p) => p.id === playerId);
        if (!player) {
            views.delete(playerId);
            continue;
        }
        if (pocketOf(player) === container || view.other === container) {
            sendView(player).catch((err) => core.log(RES, `view refresh failed: ${err.message}`, "warn"));
        }
    }
}

// --- Client requests -------------------------------------------------------------------------------

const ITEM_SCHEMA = { type: "string", maxLength: 32, pattern: /^[a-z_]+$/ };
const COUNT_SCHEMA = { type: "int", min: 1, max: 1000 };

function actorOf(player) {
    return `account:${core.getAccountId(player)}`;
}

function wireClient() {
    core.onClient(RES, "inv-inventory:open", { rateMs: 400 }, async (player) => {
        const view = views.get(player.id);
        if (view) view.other = null;
        await sendView(player);
    });

    core.onClient(RES, "inv-inventory:close", { rateMs: 200 }, (player) => {
        views.delete(player.id);
    });

    core.onClient(RES, "inv-inventory:use", { rateMs: 750, schema: { type: "object", fields: { item: ITEM_SCHEMA } } }, (player, { item }) => useItem(player, item));

    core.onClient(RES, "inv-inventory:give", { rateMs: 1000, schema: { type: "object", fields: { item: ITEM_SCHEMA, count: COUNT_SCHEMA } } }, async (player, { item, count }) => {
        const from = pocketOf(player);
        if (!from || !ITEMS[item]) return;
        const p = player.position;
        const candidates = World.getPlayersWithinRange(p.x, p.y, p.z, GIVE_RANGE_M).filter((other) => other.id !== player.id && pocketOf(other));
        if (candidates.length === 0) {
            core.notify(player, "Nobody close enough to hand it to.");
            return;
        }
        candidates.sort((a, b) => core.distance(a.position, p) - core.distance(b.position, p));
        const target = candidates[0];
        const refusal = await inventory.move(from, pocketOf(target), item, count, { reason: `given to ${core.getAccountId(target)}`, actor: actorOf(player) });
        if (refusal) {
            core.notify(player, refusal === "not enough" ? "You don't have that many." : `They can't carry it (${refusal}).`);
            return;
        }
        core.notify(player, `You hand over ${count} x ${ITEMS[item].label}.`);
        core.notify(target, `Someone hands you ${count} x ${ITEMS[item].label}.`);
    });

    core.onClient(RES, "inv-inventory:drop", { rateMs: 1000, schema: { type: "object", fields: { item: ITEM_SCHEMA, count: COUNT_SCHEMA } } }, async (player, { item, count }) => {
        const from = pocketOf(player);
        if (!from || !ITEMS[item]) return;
        let drop = nearestDrop(player.position);
        if (!drop) {
            if (drops.size >= MAX_DROPS) {
                core.notify(player, "There's too much junk lying around already.");
                return;
            }
            drop = createDrop(player.position);
        }
        drop.expires = Date.now() + DROP_EXPIRE_MS;
        const refusal = await inventory.move(from, `drop:${drop.id}`, item, count, { reason: "dropped", actor: actorOf(player) });
        if (refusal) {
            core.notify(player, refusal === "not enough" ? "You don't have that many." : "No room there.");
            await sweepDrops();
        }
    });

    core.onClient(
        RES,
        "inv-inventory:move",
        { rateMs: 250, schema: { type: "object", fields: { item: ITEM_SCHEMA, count: COUNT_SCHEMA, to: { type: "enum", values: ["pocket", "other"] } } } },
        async (player, { item, count, to }) => {
            const view = views.get(player.id);
            const pocket = pocketOf(player);
            if (!view || !view.other || !pocket || !ITEMS[item]) return;
            if (!canAccess(player, view.other)) {
                view.other = null;
                await sendView(player);
                return;
            }
            const [from, target] = to === "other" ? [pocket, view.other] : [view.other, pocket];
            const refusal = await inventory.move(from, target, item, count, { reason: to === "other" ? "stored" : "taken", actor: actorOf(player) });
            if (refusal) core.notify(player, refusal === "not enough" ? "There aren't that many." : `It won't fit (${refusal}).`);
        }
    );
}

Exports.register("inventory", inventory);

Events.on("playerDisconnect", (player) => {
    views.delete(player.id);
    observedMaxHealth.delete(player.id);
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    wireClient();
    core.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(async () => {
            const stale = await db.query("SELECT container, item, count FROM inv_items WHERE container LIKE 'drop:%'");
            if (stale.length > 0) {
                await db.transaction(async (tx) => {
                    for (const row of stale) await logMove(tx, row.container, null, row.item, row.count, "drop cleared on restart", RES);
                    await tx.execute("DELETE FROM inv_items WHERE container LIKE 'drop:%'");
                });
            }
            core.scheduler.every(RES, "drop sweep", 60000, sweepDrops);
            core.log(RES, `ready: ${Object.keys(ITEMS).length} items`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) {
        for (const player of onlinePlayers()) if (views.has(player.id)) player.emit("inv-inventory:hide", "{}");
        views.clear();
        return;
    }
    for (const [item, entry] of usables) if (entry.resource === resourceName) usables.delete(item);
    for (const [id, stash] of stashes) if (stash.resource === resourceName) stashes.delete(id);
    for (const [type, definition] of containerTypes) if (definition.resource === resourceName) containerTypes.delete(type);
});
