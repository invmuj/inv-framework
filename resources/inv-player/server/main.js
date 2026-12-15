const RES = "inv-player";
const POSITION_SAVE_MS = 60000;
const SNAPSHOT_MS = 3000;
const PAGE = 40;
const MAX_FAVOURITES = 30;
const OUTFIT_COLOURS = 8;
// Starting looks: ordinary people of Empire Bay. Story characters, police, prisoners, the families'
// men and the player outfits (Vito, Joe) are left out.
const STARTER_CATEGORIES = ["citizens", "italian", "irish", "black", "chinese", "sicilian", "workers"];
// Clips from these archives are not loaded in free roam, so players never see them.
const PLAYABLE_WHERE = /^(always|prison|place:|shop:)/;
// One-shot clips can leave the controls locked (M2O docs), so INV lets go after this long.
const ONE_SHOT_RELEASE_S = 8;

const fs = require("fs");
const path = require("path");

const db = Exports.get("inv-data", "db");
const core = Exports.get("inv-core", "core");
const menu = Exports.get("inv-menu", "menu");

const MIGRATIONS = [
    {
        id: "001_profiles",
        up: `CREATE TABLE IF NOT EXISTS inv_player_profiles (
            account_id CHAR(32) NOT NULL PRIMARY KEY,
            model INT NULL,
            model_color INT NOT NULL DEFAULT -1,
            walk_style VARCHAR(48) NULL,
            favourites TEXT NULL,
            x DOUBLE NULL, y DOUBLE NULL, z DOUBLE NULL,
            rw DOUBLE NULL, rx DOUBLE NULL, ry DOUBLE NULL, rz DOUBLE NULL,
            position_at DATETIME NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
    {
        id: "002_weapons",
        up: `CREATE TABLE IF NOT EXISTS inv_player_weapons (
            account_id CHAR(32) NOT NULL,
            weapon_id INT NOT NULL,
            ammo INT NOT NULL DEFAULT 0,
            clip INT NOT NULL DEFAULT 0,
            PRIMARY KEY (account_id, weapon_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
];

// --- Lists (built by tools/ambience/build-lists.py; also served to inv-ambience) ------------------

const lists = { categories: [], playerCategories: [], walkStyles: [], characters: [], emotes: [] };
const clipIndex = new Map();
const emoteById = new Map();
// Emote groups other resources add (like esx_animations' SetConfig, but per resource and removed when it stops).
const extraEmotes = new Map();

function dataDir() {
    const candidates = [];
    if (typeof __dirname === "string") candidates.push(path.join(__dirname, "..", "data"));
    candidates.push(path.join(process.cwd(), "resources", RES, "data"));
    const found = candidates.find((dir) => fs.existsSync(path.join(dir, "animations.json")));
    if (!found) throw new Error(`data folder not found (looked in ${candidates.join(", ")})`);
    return found;
}

// "sc_city_man_wall_smoke_loop1" -> "City man wall smoke loop 1"
function prettyName(name) {
    const text = String(name).replace(/^sc_/i, "").replace(/_/g, " ").replace(/([a-z])(\d)/gi, "$1 $2").replace(/\s+/g, " ").trim();
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

function loadLists() {
    const dir = dataDir();
    const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const anims = read("animations.json");
    lists.categories = anims.categories;
    lists.walkStyles = anims.walkStyles;
    lists.characters = read("characters.json").characters.filter((c) => !c.hidden);
    clipIndex.clear();
    lists.playerCategories = anims.categories
        .map((category) => ({
            id: category.id,
            label: category.label,
            scenes: category.scenes
                .map((scene) => ({ ...scene, label: prettyName(scene.scene), clips: scene.clips.filter((c) => c.where.some((w) => PLAYABLE_WHERE.test(w))) }))
                .filter((scene) => scene.clips.length > 0),
        }))
        .filter((category) => category.scenes.length > 0);
    for (const category of lists.playerCategories) {
        for (const scene of category.scenes) for (const clip of scene.clips) clipIndex.set(clip.clip.toLowerCase(), { clip, scene, category });
    }
    lists.emotes = read("emotes.json").categories;
    indexEmotes();
}

const EMOTE_TYPES = new Set(["once", "loop", "scene", "walk"]);

function checkEmote(emote, owner) {
    const problems = [];
    if (!/^[a-z0-9_]{2,24}$/.test(emote.id || "")) problems.push("id must be 2-24 of a-z 0-9 _");
    if (!EMOTE_TYPES.has(emote.type)) problems.push(`unknown type '${emote.type}'`);
    if (emote.type === "walk" && !lists.walkStyles.includes(emote.style)) problems.push(`unknown walk style '${emote.style}'`);
    if (emote.type === "scene" && !(emote.in && emote.loop)) problems.push("a scene needs in and loop");
    if ((emote.type === "once" || emote.type === "loop") && !emote.clip) problems.push("needs a clip");
    if (problems.length) core.log(RES, `emote '${emote.id}' from ${owner} skipped: ${problems.join(", ")}`, "warn");
    return problems.length === 0;
}

function allEmoteCategories() {
    return [...lists.emotes, ...[...extraEmotes.values()].flat()];
}

function indexEmotes() {
    emoteById.clear();
    for (const category of lists.emotes) category.emotes = category.emotes.filter((e) => checkEmote(e, "emotes.json"));
    for (const category of allEmoteCategories()) {
        for (const emote of category.emotes) {
            if (emoteById.has(emote.id)) core.log(RES, `emote id '${emote.id}' is used twice; the first one wins`, "warn");
            else emoteById.set(emote.id, emote);
        }
    }
}

function isLoop(clip) {
    return ["stat", "loop", "idle", ""].includes(clip.part);
}

// --- Profiles ---------------------------------------------------------------------------------------

const profiles = new Map();

function sessionOf(player) {
    return core.getSession(player);
}

function rememberPosition() {
    return core.getSetting("rememberPosition") !== false;
}

async function loadProfile(accountId) {
    const row = await db.one("SELECT * FROM inv_player_profiles WHERE account_id = ?", [accountId]);
    if (!row) return null;
    let favourites = [];
    try {
        favourites = JSON.parse(row.favourites || "[]").filter((f) => typeof f === "string");
    } catch (err) {
        favourites = [];
    }
    return {
        accountId,
        model: row.model === null ? null : Number(row.model),
        modelColor: Number(row.model_color),
        walkStyle: row.walk_style || null,
        favourites,
        position: row.x === null ? null : { x: Number(row.x), y: Number(row.y), z: Number(row.z), rw: Number(row.rw), rx: Number(row.rx), ry: Number(row.ry), rz: Number(row.rz) },
    };
}

// A look nobody has yet; once every starter look is taken, the least used one.
async function pickStarterModel() {
    const pool = lists.characters.filter((c) => STARTER_CATEGORIES.includes(c.category)).map((c) => c.index);
    if (!pool.length) return null;
    const used = new Map();
    for (const row of await db.query("SELECT model, COUNT(*) AS n FROM inv_player_profiles WHERE model IS NOT NULL GROUP BY model")) used.set(Number(row.model), Number(row.n));
    const least = Math.min(...pool.map((m) => used.get(m) || 0));
    const candidates = pool.filter((m) => (used.get(m) || 0) === least);
    return candidates[Math.floor(Math.random() * candidates.length)];
}

async function ensureProfile(accountId) {
    const existing = await loadProfile(accountId);
    if (existing && existing.model !== null) return { profile: existing, created: false };
    const model = await pickStarterModel();
    await db.execute(
        `INSERT INTO inv_player_profiles (account_id, model) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE model = VALUES(model)`,
        [accountId, model]
    );
    return { profile: await loadProfile(accountId), created: true };
}

function saveProfileField(profile, column, value) {
    return db.execute(`UPDATE inv_player_profiles SET ${column} = ? WHERE account_id = ?`, [value, profile.accountId])
        .catch((err) => core.log(RES, `saving ${column} for ${profile.accountId} failed: ${err.message}`, "error"));
}

function applyLook(player, profile) {
    try {
        if (profile.model !== null) player.setModel(profile.model);
        if (profile.modelColor >= 0) player.setModelColor(profile.modelColor);
    } catch (err) {
        core.log(RES, `applying look to ${player.nickname} failed: ${err.message}`, "warn");
    }
    applyWalkStyle(player, profile);
}

function applyWalkStyle(player, profile) {
    try {
        if (profile.walkStyle) player.setAnimStyle("common", profile.walkStyle);
        else player.clearAnimStyle();
    } catch (err) {
        core.log(RES, `walk style for ${player.nickname} failed: ${err.message}`, "warn");
    }
}

// --- Last position (ESX style) ---------------------------------------------------------------------

// Nothing in Empire Bay is this far down: a body there has fallen through the map and is never saved.
const LOWEST_Z = -250;
const HIGHEST_Z = 200; // above every roof: a body this high is held in the air, not standing anywhere

function atOrigin(p) {
    return Math.abs(Number(p.x)) < 0.5 && Math.abs(Number(p.y)) < 0.5 && Math.abs(Number(p.z)) < 0.5;
}

function positionOf(player) {
    if (player.virtualWorld) return null;
    const vehicle = player.getVehicle ? player.getVehicle() : null;
    const pos = (vehicle || player).position;
    if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return null;
    if (atOrigin(pos) || pos.z < LOWEST_Z || pos.z > HIGHEST_Z) return null;
    const rot = player.rotation || { w: 1, x: 0, y: 0, z: 0 };
    return { x: pos.x, y: pos.y, z: pos.z + (vehicle ? 1 : 0), rot };
}

// What we last saw of each player, every few seconds: once a player is leaving the game no longer says
// where they stood (0, 0, 0) or what they carried, so leaving falls back on this.
function snapshot(player, profile) {
    if (!profile.positionReady || dropping.has(player.id)) return; // held in the air: not a place to keep
    try {
        const pos = positionOf(player);
        if (pos) profile.lastPos = pos;
    } catch (err) {
        // gone
    }
    if (profile.loadoutReady) {
        const weapons = carried(player);
        if (weapons) profile.lastWeapons = weapons;
    }
}

function snapshotAll() {
    for (const player of onlinePlayers()) {
        const profile = profiles.get(player.id);
        if (profile) snapshot(player, profile);
    }
}

// gone: they have already left the game, which may answer 0, 0, 0 and no weapons by now: a position that
// can't be right is skipped (the last snapshot counts) and the weapons come from the snapshot.
async function savePosition(player, profile, gone = false) {
    if (!rememberPosition() || !profile.positionReady) return;
    if (!gone) snapshot(player, profile);
    else if (!dropping.has(player.id)) {
        try {
            const pos = positionOf(player);
            if (pos) profile.lastPos = pos;
        } catch (err) {
            // gone
        }
    }
    const pos = profile.lastPos;
    if (!pos) return;
    profile.position = { x: pos.x, y: pos.y, z: pos.z, rw: pos.rot.w, rx: pos.rot.x, ry: pos.rot.y, rz: pos.rot.z };
    await db.execute(
        "UPDATE inv_player_profiles SET x = ?, y = ?, z = ?, rw = ?, rx = ?, ry = ?, rz = ?, position_at = UTC_TIMESTAMP() WHERE account_id = ?",
        [pos.x, pos.y, pos.z, pos.rot.w, pos.rot.x, pos.rot.y, pos.rot.z, profile.accountId]
    );
}

async function saveAllPositions() {
    const pairs = onlinePlayers().map((player) => [player, profiles.get(player.id)]).filter(([, profile]) => profile);
    for (const [player, profile] of pairs) {
        await savePosition(player, profile).catch((err) => core.log(RES, `saving position of ${player.nickname} failed: ${err.message}`, "warn"));
        await saveLoadout(player, profile).catch((err) => core.log(RES, `saving weapons of ${player.nickname} failed: ${err.message}`, "warn"));
    }
}

// Back where they left: the city there isn't loaded yet when they join, so they can drop through it.
// For a while afterwards the client is asked where the ground is; below it, they're lifted onto it.
const GROUND_CHECKS = 10;
const GROUND_CHECK_EVERY_MS = 2000;
const BELOW_GROUND_M = 2;
const UNSTUCK_COOLDOWN_MS = 120000;
const lastUnstuck = new Map();

async function groundUnder(player, fromAbove = false) {
    const p = player.position;
    const probe = fromAbove ? { x: p.x, y: p.y, z: p.z, from: 1000, range: 1300 } : { x: p.x, y: p.y, z: p.z };
    try {
        const answer = await core.request(player, `${RES}:groundAt`, probe, 3000);
        return answer && Number.isFinite(answer.z) ? answer.z : null;
    } catch (err) {
        return null;
    }
}

async function liftIfBelow(player, force = false) {
    if (player.getVehicle && player.getVehicle()) return false;
    const ground = await groundUnder(player, true);
    if (ground === null) return false;
    const p = player.position;
    if (!force && p.z >= ground - BELOW_GROUND_M) return false;
    player.position = new Vector3(p.x, p.y, ground + 1);
    return true;
}

// The client saw the body drop fast. Look for the ground from high above the spot (the body may already be
// far under it): under it, put the body back where it last stood, or on top of the ground.
const FALL_BACK_MAX_M = 600;
function wireFalling() {
    core.onClient(RES, `${RES}:falling`, {
        rateMs: 3000,
        schema: { type: "object", fields: { x: { type: "number", optional: true }, y: { type: "number", optional: true }, z: { type: "number", optional: true } } },
    }, async (player, data) => {
        const profile = profiles.get(player.id);
        if (!profile || !profile.positionReady || (player.getVehicle && player.getVehicle())) return; // still being put in place after joining
        const ground = await groundUnder(player, true);
        const p = player.position;
        if (ground !== null && p.z >= ground - BELOW_GROUND_M) return; // above the ground: a real fall (a roof, a bridge)
        if (dropping.has(player.id)) return;
        const back = data && [data.x, data.y, data.z].every(Number.isFinite) && data.z > LOWEST_Z && data.z < HIGHEST_Z && (ground === null || data.z > ground - BELOW_GROUND_M - 5) ? data : null;
        const near = (s) => s && Math.hypot(s.x - p.x, s.y - p.y) < FALL_BACK_MAX_M;
        const seen = profile.lastPos && near(profile.lastPos) && profile.lastPos.z > p.z + 20 ? profile.lastPos : null;
        if (ground === null) {
            // The city hasn't loaded here: held where they last stood, never sent up into the sky, and let go
            // once it has loaded.
            const stood = near(back) ? back : seen;
            return dropOnGround(player, stood ? stood.x : p.x, stood ? stood.y : p.y, stood ? stood.z : null).catch((err) => core.log(RES, `holding ${player.nickname} failed: ${err.message}`, "warn"));
        }
        if (near(back)) {
            player.position = new Vector3(back.x, back.y, back.z + 1);
            return core.log(RES, `${player.nickname} fell through the map; put back where they last stood`);
        }
        player.position = new Vector3(p.x, p.y, ground + 1);
        core.log(RES, `${player.nickname} fell through the map; put back on the ground`);
    });
}

async function watchLanding(player) {
    for (let i = 0; i < GROUND_CHECKS; i++) {
        await new Promise((resolve) => setTimeout(resolve, GROUND_CHECK_EVERY_MS));
        if (!profiles.has(player.id) || dropping.has(player.id)) return;
        try {
            const p = player.position;
            if (p.z < LOWEST_Z) return dropOnGround(player, p.x, p.y);
        } catch (err) {
            return;
        }
        if (await liftIfBelow(player)) {
            core.log(RES, `${player.nickname} was under the map after joining; put back on the ground`);
            return;
        }
    }
}

function restorePosition(player, profile) {
    if (!rememberPosition() || !profile.position) return null;
    const p = profile.position;
    const target = { x: p.x, y: p.y, z: p.z + 0.3, rot: { w: p.rw, x: p.rx, y: p.ry, z: p.rz } };
    if (p.z < LOWEST_Z || p.z > HIGHEST_Z || atOrigin(p)) {
        // A bad save (under the map, in the sky, or 0, 0, 0 from an older version): the height is found again from
        // above, or they go to a safe place.
        if (atOrigin(p)) {
            const safe = safePlaceNear(p.x, p.y);
            Object.assign(target, { x: safe.x, y: safe.y, z: safe.z + 0.3 });
            placeAt(player, target);
            return target;
        }
        target.z = HOLD_Z;
        placeAt(player, target);
        dropOnGround(player, p.x, p.y).catch(() => {});
        return target;
    }
    placeAt(player, target);
    return target;
}

// Held still above (x, y) until the city there has loaded, then put on the ground. stoodZ: the height they last
// stood at on that spot, when known; then they are held right there (not in the sky). If the ground never
// loads, they go to a safe place instead of being dropped from high up.
const HOLD_Z = 250;
const HOLD_EVERY_MS = 500;
const HOLD_FOR_MS = 15000;
const dropping = new Set();
async function dropOnGround(player, x, y, stoodZ = null) {
    if (dropping.has(player.id)) return false;
    dropping.add(player.id);
    const name = player.nickname;
    const holdZ = Number.isFinite(stoodZ) ? stoodZ + 0.5 : HOLD_Z;
    player.emit(`${RES}:hold`, JSON.stringify({ on: true }));
    let ground = null;
    try {
        for (let waited = 0; waited < HOLD_FOR_MS && ground === null; waited += HOLD_EVERY_MS) {
            player.position = new Vector3(x, y, holdZ);
            await new Promise((resolve) => setTimeout(resolve, HOLD_EVERY_MS));
            try {
                const answer = await core.request(player, `${RES}:groundAt`, { x, y, z: 0, from: 1000, range: 1300 }, 3000);
                ground = answer && Number.isFinite(answer.z) && answer.z > LOWEST_Z ? answer.z : null;
            } catch (err) {
                ground = null;
            }
        }
        if (Number.isFinite(stoodZ)) {
            player.position = new Vector3(x, y, stoodZ + 0.5);
            core.log(RES, `${name}: the city hadn't loaded under them; held where they stood until it had${ground === null ? " (it still hasn't)" : ""}`);
        } else if (ground !== null) {
            player.position = new Vector3(x, y, ground + 1);
            core.log(RES, `${name} was under the map; put on the ground at ${x.toFixed(1)}, ${y.toFixed(1)}`);
        } else {
            const safe = safePlaceNear(x, y);
            player.position = new Vector3(safe.x, safe.y, safe.z + 0.3);
            core.log(RES, `${name}: the ground at ${x.toFixed(1)}, ${y.toFixed(1)} didn't load; moved to ${safe.name || "a safe place"}`, "warn");
        }
    } finally {
        dropping.delete(player.id);
        try {
            player.emit(`${RES}:hold`, JSON.stringify({ on: false }));
        } catch (err) {
            // gone
        }
    }
    return ground !== null;
}

// Where a player goes when the ground under their spot never loads: the nearest of inv.config.json
// "safeSpots" ([{ name, x, y, z }]), or the train station.
const DEFAULT_SAFE_SPOT = { name: "the train station", x: -556.53, y: 1684.66, z: -22.24 };
function safePlaceNear(x, y) {
    const spots = core.getSetting("safeSpots");
    const ok = (p) => p && [p.x, p.y, p.z].every(Number.isFinite);
    const places = (Array.isArray(spots) ? spots : []).filter(ok);
    let best = null;
    for (const p of places) if (!best || Math.hypot(p.x - x, p.y - y) < Math.hypot(best.x - x, best.y - y)) best = p;
    return best || DEFAULT_SAFE_SPOT;
}

function placeAt(player, target) {
    player.position = new Vector3(target.x, target.y, target.z);
    try {
        player.rotation = new Quaternion(target.rot.w, target.rot.x, target.rot.y, target.rot.z);
    } catch (err) {
        // facing is a nicety
    }
}

// Just after joining, the game still has the player at its own spawn and sends that position back, which
// can undo the move. So the server looks again a few times and puts them back on their spot while they are
// far from it. Their position is saved only once they are really there.
const SETTLE_CHECKS_MS = [1200, 3000, 6000, 10000];
const SETTLED_M = 25;
async function settleAt(player, profile, target) {
    let moved = 0;
    let before = 0;
    for (const ms of SETTLE_CHECKS_MS) {
        await new Promise((resolve) => setTimeout(resolve, ms - before));
        before = ms;
        if (profiles.get(player.id) !== profile) return false;
        if (dropping.has(player.id)) return true;
        let p;
        try {
            p = player.position;
        } catch (err) {
            return false;
        }
        if (Math.hypot(p.x - target.x, p.y - target.y) <= SETTLED_M && !atOrigin(p)) {
            if (moved) core.log(RES, `${player.nickname} was moved back to the game's spawn after joining; put on their spot again (${moved}x)`);
            return true;
        }
        moved++;
        placeAt(player, target);
    }
    core.log(RES, `${player.nickname} could not be kept at ${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)} after joining`, "warn");
    return false;
}

function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

// --- Weapons (like ESX's loadout) ---------------------------------------------------------------------
// Guns live in Mafia II's own inventory. INV writes the loadout to the database on leaving, every
// minute and a few seconds after it changes, and gives it back on the next join. Until the client has
// reported its weapons after joining, nothing is saved, so an empty early report can't wipe a loadout.

const LOADOUT_READY_MS = 15000;
const LOADOUT_SAVE_DELAY_MS = 3000;
const loadoutTimers = new Map();

function carried(player) {
    let list = [];
    try {
        list = player.getWeapons() || [];
    } catch (err) {
        return null;
    }
    return list
        .map((w) => (typeof w === "number" ? { weaponId: w, ammo: 0, clip: 0 } : { weaponId: Number(w.weaponId ?? w.id), ammo: Math.max(0, Number(w.ammo) || 0), clip: Math.max(0, Number(w.clip) || 0) }))
        .filter((w) => Number.isInteger(w.weaponId) && w.weaponId > 0);
}

async function saveLoadout(player, profile, gone = false) {
    if (!profile || !profile.loadoutReady) return;
    let weapons = carried(player);
    // Gone: the game may already answer an empty list; then what they carried a moment ago counts.
    if (gone && (!weapons || !weapons.length)) weapons = profile.lastWeapons;
    if (!weapons) return;
    await db.transaction(async (tx) => {
        await tx.execute("DELETE FROM inv_player_weapons WHERE account_id = ?", [profile.accountId]);
        for (const w of weapons) {
            await tx.execute("INSERT INTO inv_player_weapons (account_id, weapon_id, ammo, clip) VALUES (?, ?, ?, ?)", [profile.accountId, w.weaponId, w.ammo, w.clip]);
        }
    });
}

function saveLoadoutSoon(player) {
    const profile = profiles.get(player.id);
    if (!profile || !profile.loadoutReady) return;
    clearTimeout(loadoutTimers.get(player.id));
    loadoutTimers.set(player.id, setTimeout(() => {
        loadoutTimers.delete(player.id);
        saveLoadout(player, profile).catch((err) => core.log(RES, `saving weapons of ${player.nickname} failed: ${err.message}`, "warn"));
    }, LOADOUT_SAVE_DELAY_MS));
}

async function restoreLoadout(player, profile) {
    const rows = await db.query("SELECT weapon_id, ammo, clip FROM inv_player_weapons WHERE account_id = ?", [profile.accountId]);
    for (const row of rows) {
        try {
            player.giveWeapon(Number(row.weapon_id), Number(row.ammo), false);
            player.setWeaponAmmo(Number(row.weapon_id), Number(row.ammo), Number(row.clip));
        } catch (err) {
            core.log(RES, `giving weapon ${row.weapon_id} back to ${player.nickname} failed: ${err.message}`, "warn");
        }
    }
    return rows.length;
}

function markLoadoutReady(player) {
    const profile = profiles.get(player.id);
    if (profile && !profile.loadoutReady) profile.loadoutReady = true;
}

Events.on("playerWeaponAdd", (player) => {
    markLoadoutReady(player);
    saveLoadoutSoon(player);
});
Events.on("playerWeaponRemove", (player) => saveLoadoutSoon(player));
Events.on("playerAmmoChange", (player) => {
    markLoadoutReady(player);
    saveLoadoutSoon(player);
});

async function startPlayer(player, fresh) {
    const session = sessionOf(player);
    if (!session) return;
    const { profile, created } = await ensureProfile(session.accountId);
    profiles.set(player.id, profile);
    applyLook(player, profile);
    const target = fresh ? restorePosition(player, profile) : null;
    if (target) {
        core.log(RES, `${player.nickname} joins at ${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)}`);
        settleAt(player, profile, target)
            .then(() => {
                if (profiles.get(player.id) !== profile) return;
                profile.positionReady = true;
                return watchLanding(player);
            })
            .catch((err) => core.log(RES, `placing ${player.nickname} failed: ${err.message}`, "warn"));
    } else {
        profile.positionReady = true;
    }
    if (fresh) {
        const count = await restoreLoadout(player, profile);
        setTimeout(() => markLoadoutReady(player), count ? LOADOUT_READY_MS : 0);
    } else {
        profile.loadoutReady = true;
    }
    if (created) core.log(RES, `${session.name} (${session.accountId}) got starting look #${profile.model}`);
}

// --- Animations ------------------------------------------------------------------------------------

function canAnimate(player) {
    if (player.getVehicle && player.getVehicle()) {
        core.notify(player, "Not while you're in a car.");
        return false;
    }
    if (typeof player.isDead === "function" && player.isDead()) return false;
    return true;
}

// What each player is doing: { emote | clip, token, timers }. A new token cancels the old timers.
const playing = new Map();
let tokenSeq = 0;

function clearPlaying(player) {
    const current = playing.get(player.id);
    if (current) for (const timer of current.timers) clearTimeout(timer);
    playing.delete(player.id);
    return current;
}

function later(player, token, seconds, fn) {
    const current = playing.get(player.id);
    const timer = setTimeout(() => {
        const now = playing.get(player.id);
        if (now && now.token === token) fn();
    }, Math.max(0.5, seconds) * 1000);
    if (current) current.timers.push(timer);
}

function setProps(player, props) {
    try {
        if (!props) return;
        if (props.left || props.right) player.modelToHands(true, props.left || 0, props.right || 0);
        if (props.mouth) player.modelToMouth(props.mouth);
    } catch (err) {
        core.log(RES, `props for ${player.nickname} failed: ${err.message}`, "warn");
    }
}

function clearProps(player) {
    try {
        player.clearHandModels();
    } catch (err) {
        // nothing held
    }
}

function rawStop(player) {
    try {
        player.stopAnim();
    } catch (err) {
        // nothing playing
    }
    player.emit(`${RES}:animStopped`, "{}");
}

function playClip(player, clip) {
    if (!canAnimate(player)) return false;
    stopAnim(player, true);
    const loop = isLoop(clip);
    const token = ++tokenSeq;
    playing.set(player.id, { clip, token, timers: [] });
    player.playAnim(clip.clip, loop);
    player.emit(`${RES}:animStarted`, "{}");
    if (loop) core.notify(player, "X or moving stops it.");
    else later(player, token, ONE_SHOT_RELEASE_S, () => stopAnim(player, true));
    return true;
}

function playEmote(player, emote) {
    if (!canAnimate(player)) return false;
    stopAnim(player, true);
    const token = ++tokenSeq;
    playing.set(player.id, { emote, token, timers: [] });
    setProps(player, emote.props);
    if (emote.type !== "walk") player.emit(`${RES}:animStarted`, "{}");
    const set = !!emote.set;
    if (emote.type === "walk") {
        player.setAnimStyle("common", emote.style);
        core.notify(player, "X goes back to your own walk.");
    } else if (emote.type === "once") {
        player.playAnim(emote.clip, false, set);
        later(player, token, emote.seconds || 4, () => stopAnim(player, true));
    } else if (emote.type === "loop") {
        player.playAnim(emote.clip, true, set);
        core.notify(player, "X or moving stops it.");
    } else if (emote.type === "scene") {
        player.playAnim(emote.in, false, set);
        later(player, token, emote.seconds || 2, () => {
            player.playAnim(emote.loop, true, set);
            player.emit(`${RES}:animStarted`, "{}");
        });
        core.notify(player, "X or moving stops it.");
    }
    if (emote.where) core.notify(player, `Works ${emote.where}.`);
    const profile = profiles.get(player.id);
    if (profile) profile.lastEmote = emote.id;
    return true;
}

// immediate: no finishing animation (used before starting another one).
function stopAnim(player, immediate = false) {
    const current = clearPlaying(player);
    const profile = profiles.get(player.id);
    if (current && current.emote && current.emote.type === "walk") {
        if (profile) applyWalkStyle(player, profile);
        clearProps(player);
        return;
    }
    if (!immediate && current && current.emote && current.emote.type === "scene" && current.emote.out) {
        const token = ++tokenSeq;
        playing.set(player.id, { emote: { type: "finishing" }, token, timers: [] });
        player.playAnim(current.emote.out, false, !!current.emote.set);
        later(player, token, current.emote.seconds || 2, () => {
            clearPlaying(player);
            rawStop(player);
            clearProps(player);
        });
        return;
    }
    rawStop(player);
    if (current && current.emote && current.emote.props) clearProps(player);
}

function open(player, name, data, handlers) {
    return menu.open(RES, player, RES, name, { align: "top-left", ...data }, handlers);
}

// Only the player outfits (Vito, Joe, Jimmy) come in other colours; on the rest setModelColor does nothing.
function hasColours(model) {
    const look = lists.characters.find((c) => c.index === model);
    return !!look && look.category === "player";
}

// Entries other resources add to the personal menu (organization, papers...), removed when they stop.
const menuEntries = new Map();

function openPersonal(player) {
    const profile = profiles.get(player.id);
    if (!profile) return core.notify(player, "Your profile is still loading.");
    open(player, "personal", {
        title: menu.escape(player.nickname),
        subtitle: "Personal",
        elements: [
            { label: "Animations", value: "anims", submenu: true, description: "Search with /e <words>. X stops." },
            { label: "Stop animation", value: "stop" },
            { label: "Walk style", rightLabel: menu.escape(profile.walkStyle || "Default"), value: "walk", submenu: true },
            ...(hasColours(profile.model) ? [{ label: "Outfit colour", type: "slider", min: -1, max: OUTFIT_COLOURS - 1, value: profile.modelColor, description: "-1 is the outfit's own colour" }] : []),
            ...[...menuEntries.values()].map((entry) => ({ label: menu.escape(entry.label), value: `entry:${entry.id}`, submenu: true, description: entry.description ? menu.escape(entry.description) : undefined })),
        ],
    }, {
        onChange(p, element) {
            if (element.type !== "slider") return;
            profile.modelColor = element.value;
            try {
                p.setModelColor(element.value);
            } catch (err) {
                return;
            }
            saveProfileField(profile, "model_color", element.value);
        },
        onSubmit(p, element) {
            if (element.value === "anims") return openAnimCategories(p);
            if (element.value === "stop") return stopAnim(p);
            if (element.value === "walk") return openWalkStyles(p);
            if (String(element.value).startsWith("entry:")) {
                const entry = menuEntries.get(String(element.value).slice(6));
                if (entry) {
                    Promise.resolve()
                        .then(() => entry.onSelect(p))
                        .catch((err) => core.log(entry.resource, `menu entry '${entry.id}' failed: ${err.stack || err.message}`, "error"));
                }
            }
        },
    });
}

function openWalkStyles(player) {
    const profile = profiles.get(player.id);
    open(player, "walk", {
        title: "Walk style",
        elements: [{ label: "Default", value: "" }, ...lists.walkStyles.map((w) => ({ label: menu.escape(prettyName(w.replace(/([a-z])([A-Z])/g, "$1_$2"))), value: w, selected: w === profile.walkStyle }))],
    }, {
        onSubmit(p, element) {
            profile.walkStyle = element.value || null;
            applyWalkStyle(p, profile);
            saveProfileField(profile, "walk_style", profile.walkStyle);
            menu.close(p, RES, "walk");
            openPersonal(p);
        },
    });
}

function openAnimCategories(player) {
    const profile = profiles.get(player.id);
    const emoteGroups = allEmoteCategories().filter((c) => c.emotes.length);
    open(player, "anims", {
        title: "Animations",
        subtitle: "Pick a group",
        elements: [
            { label: "Favourites", rightLabel: String(profile.favourites.length), value: "fav", submenu: true, description: "Add the one you just played from its list." },
            { label: "Emotes", type: "separator" },
            ...emoteGroups.map((c) => ({ label: menu.escape(c.label), rightLabel: String(c.emotes.length), value: `emotes:${c.id}`, submenu: true })),
            { label: "Every animation", type: "separator" },
            ...lists.playerCategories.map((c) => ({ label: menu.escape(c.label), rightLabel: String(c.scenes.length), value: c.id, submenu: true })),
        ],
    }, {
        onSubmit(p, element) {
            if (element.value === "fav") return openFavourites(p);
            if (String(element.value).startsWith("emotes:")) {
                const group = allEmoteCategories().find((c) => `emotes:${c.id}` === element.value);
                return group && openEmotes(p, group);
            }
            const category = lists.playerCategories.find((c) => c.id === element.value);
            if (category) openScenes(p, category.label, category.scenes, 0);
        },
    });
}

function emoteHint(emote) {
    if (emote.type === "walk") return "walk";
    if (emote.where) return emote.where;
    return emote.type === "once" ? "" : "hold";
}

function openEmotes(player, group) {
    const profile = profiles.get(player.id);
    const data = () => ({
        title: menu.escape(group.label),
        subtitle: "Enter plays, X stops",
        elements: [
            ...group.emotes.map((emote) => ({
                label: menu.escape(emote.label),
                rightLabel: menu.escape(emoteHint(emote)),
                value: { id: emote.id },
                description: `/e ${emote.id}`,
            })),
            { label: "", type: "separator" },
            {
                label: profile.lastEmote && profile.favourites.includes(`emote:${profile.lastEmote}`) ? "Remove the last one from favourites" : "Add the last one to favourites",
                value: { fav: true },
                disabled: !profile.lastEmote,
            },
        ],
    });
    open(player, "emotes", data(), {
        onSubmit(p, element, handle) {
            const value = element.value || {};
            if (value.id) {
                const emote = emoteById.get(value.id);
                if (emote) playEmote(p, emote);
                return handle.update(data());
            }
            if (value.fav && profile.lastEmote) {
                toggleFavourite(p, profile, `emote:${profile.lastEmote}`);
                handle.update(data());
            }
        },
    });
}

function toggleFavourite(player, profile, key) {
    if (profile.favourites.includes(key)) profile.favourites = profile.favourites.filter((f) => f !== key);
    else if (profile.favourites.length >= MAX_FAVOURITES) return core.notify(player, `You can keep ${MAX_FAVOURITES} favourites.`);
    else profile.favourites.push(key);
    saveProfileField(profile, "favourites", JSON.stringify(profile.favourites));
}

function whereText(where) {
    if (where.some((w) => w === "always")) return "";
    const first = where.find((w) => PLAYABLE_WHERE.test(w)) || "";
    return first.replace(/^place:/, "at ").replace(/^shop:/, "in shop ");
}

function openScenes(player, title, scenes, page) {
    const pages = Math.max(1, Math.ceil(scenes.length / PAGE));
    const slice = scenes.slice(page * PAGE, page * PAGE + PAGE);
    open(player, "scenes", {
        title: menu.escape(title),
        subtitle: pages > 1 ? `Page ${page + 1} of ${pages}` : `${scenes.length} animations`,
        description: "Grey place names: that one only plays there.",
        elements: [
            ...slice.map((scene, i) => ({
                label: menu.escape(scene.label),
                rightLabel: menu.escape(whereText(scene.clips.flatMap((c) => c.where)) || (scene.clips.length > 1 ? `${scene.clips.length} parts` : "")),
                value: { index: page * PAGE + i },
                submenu: scene.clips.length > 1,
            })),
            ...(page > 0 ? [{ label: "‹ Previous page", value: { page: page - 1 } }] : []),
            ...(page < pages - 1 ? [{ label: "Next page ›", value: { page: page + 1 } }] : []),
        ],
    }, {
        onSubmit(p, element) {
            const value = element.value || {};
            if (value.page !== undefined) return openScenes(p, title, scenes, value.page);
            const scene = scenes[value.index];
            if (scene.clips.length === 1) return openClipActions(p, scene, scene.clips[0]);
            openClips(p, scene);
        },
    });
}

const PART_LABEL = { in: "Start", stat: "Hold", loop: "Loop", out: "Finish", look: "Look around", idle: "Idle", "": "Play" };

function openClips(player, scene) {
    open(player, "clips", {
        title: menu.escape(scene.label),
        elements: scene.clips.map((clip) => ({
            label: menu.escape(PART_LABEL[clip.part] || prettyName(clip.part)),
            rightLabel: menu.escape(whereText(clip.where)),
            value: clip.clip,
            submenu: true,
        })),
    }, {
        onSubmit(p, element) {
            const found = clipIndex.get(String(element.value).toLowerCase());
            if (found) openClipActions(p, scene, found.clip);
        },
    });
}

function openClipActions(player, scene, clip) {
    const profile = profiles.get(player.id);
    const isFavourite = () => profile.favourites.includes(clip.clip);
    const data = () => ({
        title: menu.escape(scene.label),
        subtitle: menu.escape(clip.clip),
        elements: [
            { label: "Play", value: "play" },
            { label: "Stop", value: "stop" },
            { label: isFavourite() ? "Remove from favourites" : "Add to favourites", value: "fav" },
        ],
    });
    open(player, "clip", data(), {
        onSubmit(p, element, handle) {
            if (element.value === "play") return playClip(p, clip);
            if (element.value === "stop") return stopAnim(p);
            if (element.value === "fav") {
                toggleFavourite(p, profile, clip.clip);
                handle.update(data());
            }
        },
    });
}

function openFavourites(player) {
    const profile = profiles.get(player.id);
    const rows = profile.favourites
        .map((key) => {
            if (key.startsWith("emote:")) {
                const emote = emoteById.get(key.slice(6));
                return emote && { label: menu.escape(emote.label), rightLabel: menu.escape(`/e ${emote.id}`), value: key };
            }
            const f = clipIndex.get(key.toLowerCase());
            return f && { label: menu.escape(`${f.scene.label}${f.scene.clips.length > 1 ? ` (${PART_LABEL[f.clip.part] || f.clip.part})` : ""}`), rightLabel: menu.escape(f.category.label), value: key };
        })
        .filter(Boolean);
    open(player, "favourites", {
        title: "Favourites",
        elements: rows.length ? rows : [{ label: "None yet: add one from any list", unselectable: true }],
    }, {
        onSubmit(p, element) {
            const key = String(element.value);
            if (key.startsWith("emote:")) {
                const emote = emoteById.get(key.slice(6));
                return emote && playEmote(p, emote);
            }
            const hit = clipIndex.get(key.toLowerCase());
            if (hit) playClip(p, hit.clip);
        },
    });
}

function searchScenes(words) {
    const terms = String(words).toLowerCase().split(/\s+/).filter(Boolean);
    const hits = [];
    for (const category of lists.playerCategories) {
        for (const scene of category.scenes) {
            const text = `${scene.label} ${category.label}`.toLowerCase();
            if (terms.every((t) => text.includes(t))) hits.push(scene);
        }
    }
    return hits;
}

// --- Commands & events -----------------------------------------------------------------------------

function registerCommands() {
    core.registerCommand(RES, "e", {
        help: "Play an animation: /e smoke, /e wave... (ids in the menu), /e <words> searches, /e stop stops, /e alone opens the list",
        args: [{ name: "words", type: "rest", optional: true }],
        handler(player, { words }) {
            if (!profiles.has(player.id)) return core.reply(player, "Your profile is still loading.");
            if (!words) return openAnimCategories(player);
            if (words.toLowerCase() === "stop") return stopAnim(player);
            const emote = emoteById.get(words.toLowerCase());
            if (emote) return playEmote(player, emote);
            const exact = clipIndex.get(words.toLowerCase());
            if (exact) return playClip(player, exact.clip);
            const hits = searchScenes(words);
            if (!hits.length) return core.reply(player, `No animation matches '${words}'.`);
            if (hits.length === 1 && hits[0].clips.length === 1) return playClip(player, hits[0].clips[0]);
            openScenes(player, `Search: ${words}`, hits.slice(0, 400), 0);
        },
    });

    core.registerCommand(RES, "unstuck", {
        help: "Fell under the map or stuck in a wall? Puts you on the ground where you are (every 2 minutes)",
        async handler(player) {
            const since = Date.now() - (lastUnstuck.get(player.id) || 0);
            if (since < UNSTUCK_COOLDOWN_MS) return core.reply(player, `Wait ${Math.ceil((UNSTUCK_COOLDOWN_MS - since) / 1000)} s.`);
            if (player.getVehicle && player.getVehicle()) return core.reply(player, "Get out of the car first.");
            lastUnstuck.set(player.id, Date.now());
            if (await liftIfBelow(player, true)) {
                core.log(RES, `${player.nickname} used /unstuck`);
                return core.reply(player, "Back on solid ground.");
            }
            core.reply(player, "The ground there hasn't loaded on your side. Try again in a moment.");
            lastUnstuck.delete(player.id);
        },
    });

    core.registerCommand(RES, "model", {
        permission: "staff.player",
        help: "Change a player's look for good: /model <player> <number | random>",
        args: [
            { name: "player", type: "player" },
            { name: "model", type: "string" },
        ],
        async handler(player, { player: target, model }) {
            const profile = profiles.get(target.id);
            if (!profile) return core.reply(player, "Their profile is still loading.");
            const index = model === "random" ? await pickStarterModel() : Number(model);
            if (!Number.isInteger(index) || index < 0) return core.reply(player, "Give a model number or 'random' (see reference/characters.md).");
            profile.model = index;
            applyLook(target, profile);
            await saveProfileField(profile, "model", index);
            core.log(RES, `${player.nickname} set ${target.nickname}'s look to #${index}`, "audit");
            core.reply(player, `${target.nickname} now has look #${index}.`);
        },
    });
}

function wireClient() {
    core.onClient(RES, `${RES}:menu`, { rateMs: 300 }, (player) => {
        if (menu.isOpen(player, RES, "personal")) return menu.closeAll(player);
        openPersonal(player);
    });
    core.onClient(RES, `${RES}:stopAnim`, { rateMs: 300, schema: { type: "object", fields: { moved: { type: "bool", optional: true } } } }, (player, data) => {
        const current = playing.get(player.id);
        if (data && data.moved && (!current || (current.emote && current.emote.type === "walk"))) return;
        stopAnim(player);
    });
}

const api = {
    lists: () => lists,
    getProfile(player) {
        const profile = profiles.get(player.id);
        return profile ? { model: profile.model, modelColor: profile.modelColor, walkStyle: profile.walkStyle } : null;
    },
    prettyName,
    // Add a group of emotes, removed again when the resource stops. Emotes use the emotes.json fields.
    registerEmotes(resource, category) {
        const accepted = { id: `${resource}:${category.id}`, label: String(category.label || category.id), emotes: (category.emotes || []).filter((e) => checkEmote(e, resource)) };
        if (!extraEmotes.has(resource)) extraEmotes.set(resource, []);
        extraEmotes.get(resource).push(accepted);
        indexEmotes();
        return accepted.emotes.length;
    },
    getEmotes: () => allEmoteCategories().map((c) => ({ id: c.id, label: c.label, emotes: c.emotes.map((e) => ({ ...e })) })),
    playEmote(player, id) {
        const emote = emoteById.get(id);
        return emote ? playEmote(player, emote) : false;
    },
    stopEmote: (player) => stopAnim(player),
    // Adds a line to the personal menu (M): { id, label, description?, onSelect(player) }.
    addMenuEntry(resource, entry) {
        if (!entry || !/^[a-z0-9_-]{2,32}$/.test(entry.id || "") || typeof entry.onSelect !== "function") throw new Error("menu entry needs an id (a-z 0-9 _ -) and onSelect");
        menuEntries.set(entry.id, { ...entry, resource });
    },
};

Exports.register("player", api);

Events.on("inv-core:sessionReady", (player, info) => {
    startPlayer(player, !!(info && info.fresh)).catch((err) => core.log(RES, `starting ${player.nickname} failed: ${err.stack || err.message}`, "error"));
});

Events.on("inv-core:sessionEnded", (player) => {
    clearPlaying(player);
    const profile = profiles.get(player.id);
    profiles.delete(player.id);
    clearTimeout(loadoutTimers.get(player.id));
    loadoutTimers.delete(player.id);
    if (profile) savePosition(player, profile, true).catch((err) => core.log(RES, `saving position of ${player.nickname} failed: ${err.message}`, "warn"));
    if (profile) saveLoadout(player, profile, true).catch((err) => core.log(RES, `saving weapons of ${player.nickname} failed: ${err.message}`, "warn"));
});

Events.on("playerSpawn", (player) => {
    const profile = profiles.get(player.id);
    if (profile) applyWalkStyle(player, profile);
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    loadLists();
    core.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(async () => {
            wireClient();
            wireFalling();
            registerCommands();
            core.scheduler.every(RES, "snapshot players", SNAPSHOT_MS, snapshotAll);
            core.scheduler.every(RES, "save positions", POSITION_SAVE_MS, saveAllPositions);
            for (const player of onlinePlayers()) if (sessionOf(player)) await startPlayer(player, false);
            const animCount = lists.playerCategories.reduce((n, c) => n + c.scenes.length, 0);
            core.log(RES, `ready: ${emoteById.size} emotes, ${animCount} animations in ${lists.playerCategories.length} groups, remember position ${rememberPosition() ? "on" : "off"}`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) {
        if (extraEmotes.delete(resourceName)) indexEmotes();
        for (const [id, entry] of menuEntries) if (entry.resource === resourceName) menuEntries.delete(id);
        return;
    }
    saveAllPositions();
    for (const player of onlinePlayers()) if (playing.has(player.id)) stopAnim(player, true);
    profiles.clear();
});
