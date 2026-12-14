const RES = "inv-shops";

const fs = require("fs");
const path = require("path");

const core = Exports.get("inv-core", "core");

// Mafia II's own shops (gas station, bars, diners, gun and clothes shops). The game shows the menu
// and hands over what was bought; M2O leaves the charging to the server (playerShopBuy). INV takes it
// from the player's cash in the ledger. The native menu only lets players buy what the native money
// counter covers, and inv-core mirrors INV cash onto that counter.

const seen = new Set();
const applied = [];

function loadFile() {
    const dirs = [];
    if (typeof __dirname === "string") dirs.push(path.join(__dirname, "..", "data"));
    dirs.push(path.join(process.cwd(), "resources", RES, "data"));
    const dir = dirs.find((d) => fs.existsSync(path.join(d, "shops.json")));
    if (!dir) return {};
    return JSON.parse(fs.readFileSync(path.join(dir, "shops.json"), "utf8"));
}

function loadOverrides() {
    return loadFile().shops || {};
}

// --- Rules: who may use a shop ------------------------------------------------------------------
// From shops.json ("rules": { "Gunshop": { "license": "firearms", "message": "..." } }) and from
// other resources (shops.addRule). A rule's check(player) returns a reason to refuse, or nothing.
// Barred shops are sent to the player's client, which stops the native menu from opening; the
// server refuses the purchase too, in case a client ignores that.

const rules = new Map();

function matches(rule, shopName, shopPath) {
    return rule.shops.some((s) => s === shopName || (shopPath && shopPath.includes(s)));
}

function licenseRule(type, message) {
    return (player) => (core.licenses.hasCached(player, type) ? null : message || `You need a ${core.licenses.types()[type] || type}.`);
}

function addRule(resource, rule) {
    if (!rule || !rule.name || !String(rule.name).startsWith(`${resource}:`)) throw new Error(`shop rule name must look like '${resource}:something'`);
    if (!Array.isArray(rule.shops) || !rule.shops.length) throw new Error(`shop rule '${rule.name}' needs shops`);
    if (typeof rule.check !== "function") throw new Error(`shop rule '${rule.name}' needs check(player)`);
    rules.set(rule.name, { ...rule, resource });
    pushAccessToAll();
}

function loadFileRules() {
    for (const [name, rule] of rules) if (rule.resource === RES) rules.delete(name);
    const types = core.licenses.types();
    for (const [shop, rule] of Object.entries(loadFile().rules || {})) {
        if (rule.license && !types[rule.license]) {
            core.log(RES, `shops.json rule for '${shop}': unknown licence '${rule.license}'`, "warn");
            continue;
        }
        if (rule.license) rules.set(`${RES}:${shop}`, { name: `${RES}:${shop}`, resource: RES, shops: [shop], check: licenseRule(rule.license, rule.message) });
    }
}

function refusal(player, shopName, shopPath) {
    for (const rule of rules.values()) {
        if (!matches(rule, shopName, shopPath)) continue;
        try {
            const reason = rule.check(player);
            if (reason) return String(reason);
        } catch (err) {
            core.log(rule.resource, `shop rule '${rule.name}' failed: ${err.message}`, "warn");
            return "The shop is closed.";
        }
    }
    return null;
}

function barredFor(player) {
    const barred = {};
    for (const rule of rules.values()) {
        for (const shop of rule.shops) {
            if (barred[shop]) continue;
            const reason = refusal(player, shop, "");
            if (reason) barred[shop] = reason;
        }
    }
    return barred;
}

function pushAccess(player) {
    if (!core.getSession(player)) return;
    player.emit(`${RES}:access`, JSON.stringify({ barred: barredFor(player) }));
}

function pushAccessToAll() {
    for (const player of World.players ? World.players.filter(() => true) : []) pushAccess(player);
}

function clearOverrides() {
    for (const [shop, slot] of applied.splice(0)) {
        try {
            Shop.clearItem(shop, slot);
        } catch (err) {
            // already gone
        }
    }
}

function applyOverrides(shops = loadOverrides()) {
    clearOverrides();
    for (const [shop, slots] of Object.entries(shops)) {
        for (const [key, item] of Object.entries(slots || {})) {
            const slot = Number(key);
            if (!Number.isInteger(slot) || slot < 0) {
                core.log(RES, `shops.json: '${shop}' slot '${key}' is not a number; skipped`, "warn");
                continue;
            }
            try {
                Shop.setItem(shop, slot, item.enabled !== false, item.visible, item.price, item.ammoPrice);
                applied.push([shop, slot]);
            } catch (err) {
                core.log(RES, `shops.json: '${shop}' slot ${slot}: ${err.message}`, "warn");
            }
        }
    }
    return applied.length;
}

function learn(key, text) {
    if (seen.has(key)) return;
    seen.add(key);
    core.log(RES, text);
}

Events.on("playerShopOpen", (player, shopName, shopPath) => {
    learn(`open:${shopName}`, `${player.nickname} opened '${shopName}' (${shopPath})`);
    if (refusal(player, shopName, shopPath)) {
        core.log(RES, `${player.nickname} opened '${shopName}' although barred from it; their client let the menu through`, "warn");
        pushAccess(player);
    }
});

core.onClient(RES, `${RES}:refused`, { rateMs: 1000, schema: { type: "object", fields: { shop: { type: "string", maxLength: 96 } } } }, () => {
    // The client turned the menu away; the HUD message already told the player why.
});

Events.on("playerShopBuy", (player, shopName, itemIndex, weaponId, price, secondary, shopPath) => {
    learn(`buy:${shopName}:${itemIndex}:${secondary}`, `'${shopName}' bought slot ${itemIndex}${secondary ? " (ammo)" : ""}: weapon/prop id ${weaponId}, $${Number(price).toFixed(2)} (${shopPath})`);
    const barred = refusal(player, shopName, shopPath);
    if (barred) {
        // The game already handed the item over. Take a weapon back; charge nothing.
        if (!secondary && weaponId > 0) {
            try {
                player.removeWeapon(weaponId);
            } catch (err) {
                // not a weapon after all
            }
        }
        core.notify(player, barred, 5, { type: "error" });
        core.log(RES, `${player.nickname} bought slot ${itemIndex} from '${shopName}' while barred (${barred}); refused`, "warn");
        return;
    }
    const cents = Math.round(Number(price) * 100);
    if (!(cents > 0)) return;
    const owner = core.ownerOf(player);
    if (!owner) {
        core.log(RES, `${player.nickname} bought from '${shopName}' with no money owner; not charged`, "warn");
        return;
    }
    const reason = `${shopName}: slot ${itemIndex}${secondary ? " ammo" : ""}`;
    core.money
        .remove(owner, "cash", cents, reason, `account:${core.getAccountId(player)}`)
        .then((paid) => {
            if (paid) return;
            // The native menu checks the mirrored cash, so this means the mirror and the ledger drifted.
            core.log(RES, `${player.nickname} got '${reason}' ($${(cents / 100).toFixed(2)}) without enough INV cash`, "warn");
            return core.syncCash(player);
        })
        .catch((err) => core.log(RES, `charging ${player.nickname} for '${reason}' failed: ${err.message}`, "error"));
});

Exports.register("shops", {
    reload: (shops) => applyOverrides(shops || loadOverrides()),
    // Who may use a shop: { name: "<resource>:...", shops: ["Gunshop"], check(player) -> reason | null }.
    addRule,
    removeRule(resource, name) {
        const rule = rules.get(name);
        if (rule && rule.resource === resource) rules.delete(name);
        pushAccessToAll();
    },
    refusal: (player, shopName) => refusal(player, shopName, ""),
    refreshAccess: pushAccess,
});

Events.on("inv-core:sessionReady", (player) => pushAccess(player));

Events.on("inv-core:licenseChanged", (owner) => {
    for (const player of World.players ? World.players.filter(() => true) : []) if (core.ownerOf(player) === owner) pushAccess(player);
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.ready()
        .then(() => {
            const count = applyOverrides();
            loadFileRules();
            pushAccessToAll();
            core.registerCommand(RES, "shopprices", {
                permission: "staff.world",
                help: "Reload native shop prices from data/shops.json",
                handler(player) {
                    loadFileRules();
                    pushAccessToAll();
                    core.reply(player, `${applyOverrides()} shop price overrides applied, ${rules.size} shop rules.`);
                },
            });
            core.log(RES, `ready: native shops charge INV cash; ${count} price overrides, ${rules.size} shop rules`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) return clearOverrides();
    let removed = false;
    for (const [name, rule] of rules) {
        if (rule.resource === resourceName) {
            rules.delete(name);
            removed = true;
        }
    }
    if (removed) pushAccessToAll();
});
