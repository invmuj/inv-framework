const RES = "inv-core";
const CONFIG_FILE = "inv.config.json";

const STAFF_GROUPS = [
    { id: "user", permissions: ["cmd.help"] },
    { id: "helper", permissions: ["staff.see"] },
    { id: "mod", permissions: ["staff.kick", "staff.teleport", "staff.scout", "staff.player", "staff.announce"] },
    { id: "admin", permissions: ["staff.*"] },
    { id: "owner", permissions: ["*"] },
];
const MONEY_ACCOUNTS = ["cash", "bank", "dirty"];
const OWNER_PATTERN = /^[a-z]+:[A-Za-z0-9_-]{1,48}$/;
const ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/i;
const MAX_CENTS = Number.MAX_SAFE_INTEGER;
const DISCORD_MIN_GAP_MS = 1100;
const GAME_CLOCK_POLL_MS = 2000;

const fs = require("fs");
const path = require("path");

const db = Exports.get("inv-data", "db");

let coreReady = false;
let resolveCoreReady;
const coreReadyPromise = new Promise((resolve) => {
    resolveCoreReady = resolve;
});

// World.players / World.vehicles are engine collections with .filter() but no iterator: copy them into real arrays.
function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function readConfig() {
    let dir = process.cwd();
    for (let i = 0; i < 3; i++) {
        const file = path.join(dir, CONFIG_FILE);
        if (fs.existsSync(file)) {
            try {
                return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
            } catch (err) {
                console.log(`cannot read ${file}: ${err.message}`);
                return {};
            }
        }
        dir = path.dirname(dir);
    }
    return {};
}

const config = readConfig();
const SECRET_SETTINGS = new Set(["db", "localDb", "packageSecret", "discordWebhook"]);
const settings = {
    allowlist: config.allowlist === true,
    // Roleplay default: strangers have no name over their head. "nametags": true in inv.config.json shows them.
    nametags: config.nametags === true,
    discordWebhook: (process.env && process.env.INV_DISCORD_WEBHOOK) || config.discordWebhook || "",
};

// --- Logging ---------------------------------------------------------------------------------------

const discordQueue = [];
let discordBusy = false;

async function drainDiscord() {
    if (discordBusy) return;
    discordBusy = true;
    while (discordQueue.length > 0) {
        const content = discordQueue.shift();
        try {
            await fetch(settings.discordWebhook, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: content.slice(0, 1900) }),
            });
        } catch (err) {
            console.log(`discord webhook failed: ${err.message}`);
        }
        await new Promise((resolve) => setTimeout(resolve, DISCORD_MIN_GAP_MS));
    }
    discordBusy = false;
}

function log(resource, message, level = "info") {
    const tag = resource === RES ? "" : `(${resource}) `;
    console.log(`${tag}${level === "info" ? "" : level.toUpperCase() + " "}${message}`);
    if (settings.discordWebhook && level !== "info") {
        discordQueue.push(`**${level}** \`${resource}\` ${message}`);
        drainDiscord();
    }
}

// --- Migrations ------------------------------------------------------------------------------------

const MIGRATIONS = [
    {
        id: "001_accounts",
        up: `CREATE TABLE IF NOT EXISTS inv_accounts (
            account_id CHAR(32) NOT NULL PRIMARY KEY,
            last_name VARCHAR(64) NOT NULL DEFAULT '',
            staff_group VARCHAR(16) NOT NULL DEFAULT 'user',
            first_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_seen DATETIME NULL,
            banned_until DATETIME NULL,
            ban_reason VARCHAR(255) NULL,
            banned_by VARCHAR(64) NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
    {
        id: "002_allowlist",
        up: `CREATE TABLE IF NOT EXISTS inv_allowlist (
            account_id CHAR(32) NOT NULL PRIMARY KEY,
            added_by VARCHAR(64) NOT NULL,
            note VARCHAR(255) NOT NULL DEFAULT '',
            added_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
    {
        id: "003_money",
        up: [
            `CREATE TABLE IF NOT EXISTS inv_balances (
                owner VARCHAR(64) NOT NULL,
                account VARCHAR(16) NOT NULL,
                cents BIGINT NOT NULL DEFAULT 0,
                PRIMARY KEY (owner, account),
                CONSTRAINT inv_balances_non_negative CHECK (cents >= 0)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
            `CREATE TABLE IF NOT EXISTS inv_ledger (
                id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
                at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                from_owner VARCHAR(64) NULL,
                from_account VARCHAR(16) NULL,
                to_owner VARCHAR(64) NULL,
                to_account VARCHAR(16) NULL,
                cents BIGINT NOT NULL,
                reason VARCHAR(128) NOT NULL,
                actor VARCHAR(64) NULL,
                KEY inv_ledger_from (from_owner, at),
                KEY inv_ledger_to (to_owner, at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        ],
    },
    {
        id: "004_licenses",
        up: `CREATE TABLE IF NOT EXISTS inv_licenses (
            owner VARCHAR(64) NOT NULL,
            type VARCHAR(24) NOT NULL,
            issued_by VARCHAR(64) NOT NULL,
            issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (owner, type)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    },
];

// --- Permissions -----------------------------------------------------------------------------------

const groupIndex = new Map(STAFF_GROUPS.map((group, index) => [group.id, index]));

function permissionsOf(groupId) {
    const top = groupIndex.has(groupId) ? groupIndex.get(groupId) : 0;
    return STAFF_GROUPS.slice(0, top + 1).flatMap((group) => group.permissions);
}

function matches(granted, wanted) {
    if (granted === "*" || granted === wanted) return true;
    return granted.endsWith(".*") && wanted.startsWith(granted.slice(0, -1));
}

function groupHas(groupId, permission) {
    if (!permission) return true;
    return permissionsOf(groupId).some((granted) => matches(granted, permission));
}

function groupRank(groupId) {
    return groupIndex.has(groupId) ? groupIndex.get(groupId) : 0;
}

// --- Sessions --------------------------------------------------------------------------------------

const sessions = new Map();

function sessionOf(player) {
    return player ? sessions.get(player.id) || null : null;
}

function actorOf(player) {
    const session = sessionOf(player);
    return session ? `account:${session.accountId}` : "unknown";
}

async function touchAccount(accountId, name) {
    await db.execute(
        `INSERT INTO inv_accounts (account_id, last_name, last_seen) VALUES (?, ?, UTC_TIMESTAMP())
         ON DUPLICATE KEY UPDATE last_name = VALUES(last_name), last_seen = VALUES(last_seen)`,
        [accountId, String(name || "").slice(0, 64)]
    );
    return db.one("SELECT * FROM inv_accounts WHERE account_id = ?", [accountId]);
}

async function openSession(player, fresh = false) {
    if (sessions.has(player.id)) return;
    const accountId = player.accountId;
    if (!ACCOUNT_ID_PATTERN.test(accountId || "")) {
        log(RES, `player ${player.nickname} (${player.id}) has no valid accountId, kicking`, "warn");
        player.kick("Your game could not prove its account. Restart the game and try again.");
        return;
    }
    const account = await touchAccount(accountId, player.nickname);
    if (sessions.has(player.id)) return;
    applyNametag(player);
    const session = { player, accountId, group: account.staff_group, name: player.nickname, since: Date.now() };
    sessions.set(player.id, session);
    const licenseOwner = ownerOf(player);
    if (licenseOwner) await loadLicenses(licenseOwner).catch((err) => log(RES, `loading licences for ${player.nickname} failed: ${err.message}`, "warn"));
    // fresh: the player just joined (not a hot restart of inv-core), so it is safe to move them.
    Events.emit("inv-core:sessionReady", player, { fresh });
    syncCash(player).catch((err) => log(RES, `cash mirror for ${player.nickname} failed: ${err.message}`, "warn"));
    log(RES, `session open: ${player.nickname} (${player.id}) account ${accountId} group ${session.group}`);
}

function applyNametag(player) {
    try {
        player.setNametagVisible(settings.nametags);
        player.setNametagHealthVisible(settings.nametags);
    } catch (err) {
        log(RES, `nametag setting failed for ${player.nickname}: ${err.message}`, "warn");
    }
}

async function closeSession(player) {
    const session = sessions.get(player.id);
    if (!session) return;
    sessions.delete(player.id);
    rateLimits.delete(player.id);
    for (const [token, pending] of pendingRequests) {
        if (pending.playerId === player.id) {
            clearTimeout(pending.timer);
            pendingRequests.delete(token);
        }
    }
    Events.emit("inv-core:sessionEnded", player, session.accountId);
    try {
        await db.execute("UPDATE inv_accounts SET last_seen = UTC_TIMESTAMP() WHERE account_id = ?", [session.accountId]);
    } catch (err) {
        log(RES, `last_seen update failed for ${session.accountId}: ${err.message}`, "warn");
    }
}

function formatUntil(date) {
    return date ? new Date(date).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "";
}

async function admit(connection) {
    if (!coreReady) {
        connection.reject("The server is still starting. Try again in a minute.");
        return;
    }
    const accountId = connection.accountId;
    if (!ACCOUNT_ID_PATTERN.test(accountId || "")) {
        connection.reject("Your game could not prove its account. Restart the game and try again.");
        return;
    }
    connection.update("Checking your papers...");
    const account = await db.one("SELECT staff_group, banned_until, ban_reason FROM inv_accounts WHERE account_id = ?", [accountId]);
    if (account && account.banned_until && new Date(account.banned_until) > new Date()) {
        connection.reject(`You are banned until ${formatUntil(account.banned_until)}. Reason: ${account.ban_reason || "none given"}`);
        return;
    }
    if (settings.allowlist && !(account && groupRank(account.staff_group) > 0)) {
        const listed = await db.one("SELECT 1 AS ok FROM inv_allowlist WHERE account_id = ?", [accountId]);
        if (!listed) {
            connection.reject(`This server is allowlisted. Give staff your account id: ${accountId}`);
        }
    }
}

// --- Money -----------------------------------------------------------------------------------------

function checkOwner(owner) {
    if (typeof owner !== "string" || !OWNER_PATTERN.test(owner)) throw new Error(`invalid money owner '${owner}'`);
}

function checkAccount(account) {
    if (!MONEY_ACCOUNTS.includes(account)) throw new Error(`invalid money account '${account}'`);
}

function checkCents(cents) {
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS) throw new Error(`invalid amount '${cents}' (positive whole cents)`);
}

function checkReason(reason) {
    if (typeof reason !== "string" || reason.trim() === "") throw new Error("money changes need a reason");
    return reason.slice(0, 128);
}

async function lockBalance(tx, owner, account) {
    await tx.execute("INSERT IGNORE INTO inv_balances (owner, account, cents) VALUES (?, ?, 0)", [owner, account]);
    const row = await tx.one("SELECT cents FROM inv_balances WHERE owner = ? AND account = ? FOR UPDATE", [owner, account]);
    return Number(row.cents);
}

async function setBalance(tx, owner, account, cents) {
    await tx.execute("UPDATE inv_balances SET cents = ? WHERE owner = ? AND account = ?", [cents, owner, account]);
}

async function writeLedger(tx, entry) {
    await tx.execute(
        `INSERT INTO inv_ledger (from_owner, from_account, to_owner, to_account, cents, reason, actor)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [entry.fromOwner || null, entry.fromAccount || null, entry.toOwner || null, entry.toAccount || null, entry.cents, entry.reason, entry.actor || null]
    );
}

function announceBalance(owner, account, cents) {
    Events.emit("inv-core:balanceChanged", owner, account, cents);
    if (account === "cash") for (const player of onlinePlayers()) if (ownerOf(player) === owner) mirrorCash(player, cents);
}

// Mafia II's own HUD money and native shops read the player's native money. INV keeps cash in the
// database (the truth) and mirrors it onto the native counter after every change. "nativeCash": false
// in inv.config.json turns the mirror off.
function mirrorCash(player, cents) {
    if (config.nativeCash === false) return;
    try {
        const want = Math.max(0, cents) / 100;
        const have = player.getMoney();
        const diff = Math.round((want - have) * 100) / 100;
        if (diff > 0) player.addMoney(diff);
        else if (diff < 0) player.removeMoney(-diff);
    } catch (err) {
        log(RES, `cash mirror for ${player.nickname} failed: ${err.message}`, "warn");
    }
}

async function syncCash(player) {
    const owner = ownerOf(player);
    if (!owner) return;
    mirrorCash(player, await money.get(owner, "cash"));
}

const money = {
    accounts: MONEY_ACCOUNTS.slice(),

    async get(owner, account) {
        checkOwner(owner);
        checkAccount(account);
        const row = await db.one("SELECT cents FROM inv_balances WHERE owner = ? AND account = ?", [owner, account]);
        return row ? Number(row.cents) : 0;
    },

    async getAll(owner) {
        checkOwner(owner);
        const rows = await db.query("SELECT account, cents FROM inv_balances WHERE owner = ?", [owner]);
        const result = Object.fromEntries(MONEY_ACCOUNTS.map((account) => [account, 0]));
        for (const row of rows) result[row.account] = Number(row.cents);
        return result;
    },

    async add(owner, account, cents, reason, actor) {
        checkOwner(owner);
        checkAccount(account);
        checkCents(cents);
        const why = checkReason(reason);
        const balance = await db.transaction(async (tx) => {
            const current = await lockBalance(tx, owner, account);
            if (current + cents > MAX_CENTS) throw new Error("balance overflow");
            await setBalance(tx, owner, account, current + cents);
            await writeLedger(tx, { toOwner: owner, toAccount: account, cents, reason: why, actor });
            return current + cents;
        });
        announceBalance(owner, account, balance);
        return balance;
    },

    async remove(owner, account, cents, reason, actor) {
        checkOwner(owner);
        checkAccount(account);
        checkCents(cents);
        const why = checkReason(reason);
        const balance = await db.transaction(async (tx) => {
            const current = await lockBalance(tx, owner, account);
            if (current < cents) return null;
            await setBalance(tx, owner, account, current - cents);
            await writeLedger(tx, { fromOwner: owner, fromAccount: account, cents, reason: why, actor });
            return current - cents;
        });
        if (balance === null) return false;
        announceBalance(owner, account, balance);
        return true;
    },

    // Rows are locked in a fixed order so two opposite transfers can't deadlock each other.
    async transfer({ from, fromAccount, to, toAccount, cents, reason, actor }) {
        checkOwner(from);
        checkOwner(to);
        checkAccount(fromAccount);
        checkAccount(toAccount);
        checkCents(cents);
        const why = checkReason(reason);
        if (from === to && fromAccount === toAccount) throw new Error("transfer to the same balance");
        const result = await db.transaction(async (tx) => {
            const keys = [
                [from, fromAccount],
                [to, toAccount],
            ].sort((a, b) => (a.join("|") < b.join("|") ? -1 : 1));
            const balances = new Map();
            for (const [owner, account] of keys) balances.set(`${owner}|${account}`, await lockBalance(tx, owner, account));
            const source = balances.get(`${from}|${fromAccount}`);
            const target = balances.get(`${to}|${toAccount}`);
            if (source < cents) return null;
            if (target + cents > MAX_CENTS) throw new Error("balance overflow");
            await setBalance(tx, from, fromAccount, source - cents);
            await setBalance(tx, to, toAccount, target + cents);
            await writeLedger(tx, { fromOwner: from, fromAccount, toOwner: to, toAccount, cents, reason: why, actor });
            return { source: source - cents, target: target + cents };
        });
        if (result === null) return false;
        announceBalance(from, fromAccount, result.source);
        announceBalance(to, toAccount, result.target);
        return true;
    },

    format(cents) {
        const sign = cents < 0 ? "-" : "";
        const abs = Math.abs(cents);
        return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
    },

    parse(text) {
        const match = /^\$?(\d{1,13})(?:\.(\d{1,2}))?$/.exec(String(text).trim());
        if (!match) return null;
        return Number(match[1]) * 100 + Number((match[2] || "0").padEnd(2, "0"));
    },
};

// --- Commands --------------------------------------------------------------------------------------

const commands = new Map();
const aliases = new Map();

function findPlayer(text) {
    const players = onlinePlayers();
    const asId = Number(text);
    if (Number.isInteger(asId)) {
        const byId = players.find((p) => p.id === asId);
        if (byId) return byId;
    }
    const lower = String(text).toLowerCase();
    const exact = players.filter((p) => String(p.nickname).toLowerCase() === lower);
    if (exact.length === 1) return exact[0];
    const prefix = players.filter((p) => String(p.nickname).toLowerCase().startsWith(lower));
    return prefix.length === 1 ? prefix[0] : null;
}

function parseArgs(specs, raw) {
    const values = {};
    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        if (spec.type === "rest") {
            const rest = raw.slice(i).join(" ").trim();
            if (!rest && !spec.optional) return { error: `missing <${spec.name}>` };
            values[spec.name] = rest || undefined;
            break;
        }
        const token = raw[i];
        if (token === undefined || token === "") {
            if (!spec.optional) return { error: `missing <${spec.name}>` };
            continue;
        }
        let value;
        switch (spec.type) {
            case "int":
                value = Number(token);
                if (!Number.isInteger(value)) return { error: `<${spec.name}> must be a whole number` };
                break;
            case "number":
                value = Number(token);
                if (!Number.isFinite(value)) return { error: `<${spec.name}> must be a number` };
                break;
            case "money":
                value = money.parse(token);
                if (value === null || value <= 0) return { error: `<${spec.name}> must be an amount like 12.50` };
                break;
            case "player":
                value = findPlayer(token);
                if (!value) return { error: `no single player matches '${token}'` };
                break;
            case "account":
                if (ACCOUNT_ID_PATTERN.test(token)) {
                    value = token.toLowerCase();
                } else {
                    const target = findPlayer(token);
                    const session = sessionOf(target);
                    if (!session) return { error: `'${token}' is not an account id or an online player` };
                    value = session.accountId;
                }
                break;
            default:
                value = token;
        }
        if (spec.choices && !spec.choices.includes(value)) return { error: `<${spec.name}> must be one of: ${spec.choices.join(", ")}` };
        values[spec.name] = value;
    }
    return { values };
}

function usageOf(command) {
    const parts = command.args.map((spec) => (spec.optional ? `[${spec.name}]` : `<${spec.name}>`));
    return `/${command.name}${parts.length ? " " + parts.join(" ") : ""}`;
}

function registerCommand(resource, name, definition) {
    const key = String(name).toLowerCase();
    if (commands.has(key) && commands.get(key).resource !== resource) {
        throw new Error(`command /${key} already registered by ${commands.get(key).resource}`);
    }
    const command = {
        name: key,
        resource,
        permission: definition.permission || null,
        help: definition.help || "",
        args: definition.args || [],
        handler: definition.handler,
        aliases: (definition.aliases || []).map((a) => a.toLowerCase()),
    };
    commands.set(key, command);
    for (const alias of command.aliases) aliases.set(alias, key);
}

function unregisterResource(resource) {
    for (const [key, command] of commands) {
        if (command.resource !== resource) continue;
        commands.delete(key);
        for (const alias of command.aliases) aliases.delete(alias);
    }
    for (const [id, task] of tasks) {
        if (task.resource === resource) cancelTask(id);
    }
    for (const [name, entry] of clientHandlers) {
        if (entry.resource === resource) clientHandlers.delete(name);
    }
    if (ownerResolver && ownerResolver.resource === resource) ownerResolver = null;
    for (const [name, option] of targetOptions) if (option.resource === resource) targetOptions.delete(name);
    for (const [name, point] of targetPoints) if (point.resource === resource) targetPoints.delete(name);
    for (const [name, box] of hitboxes) if (box.resource === resource) hitboxes.delete(name);
}

function reply(player, text) {
    Chat.sendToPlayer(player, text);
}

async function runCommand(player, name, rawArgs) {
    const key = String(name || "").toLowerCase();
    const command = commands.get(key) || commands.get(aliases.get(key));
    if (!command) return;
    const session = sessionOf(player);
    if (!session) {
        reply(player, "Wait a moment, your session is still loading.");
        return;
    }
    if (!groupHas(session.group, command.permission)) {
        reply(player, "You can't do that.");
        return;
    }
    const parsed = parseArgs(command.args, rawArgs || []);
    if (parsed.error) {
        reply(player, `${parsed.error}. Usage: ${usageOf(command)}`);
        return;
    }
    if (command.permission && command.permission.startsWith("staff.")) {
        log(RES, `${session.name} (${session.accountId}) ran /${command.name} ${(rawArgs || []).join(" ")}`, "audit");
    }
    try {
        await command.handler(player, parsed.values, rawArgs || []);
    } catch (err) {
        log(command.resource, `/${command.name} failed: ${err.stack || err.message}`, "error");
        reply(player, "That didn't work. Staff have been told.");
    }
}

// --- Scheduler -------------------------------------------------------------------------------------

const tasks = new Map();
let taskSeq = 0;
let clockTimer = null;
let lastGameMinute = null;

function cancelTask(id) {
    const task = tasks.get(id);
    if (!task) return;
    if (task.timer) clearInterval(task.timer);
    tasks.delete(id);
}

function gameMinuteOfDay() {
    const t = World.getTime();
    return t.hour * 60 + t.minute;
}

function tickGameClock() {
    let now;
    try {
        now = gameMinuteOfDay();
    } catch (err) {
        return;
    }
    if (lastGameMinute === null) {
        lastGameMinute = now;
        return;
    }
    if (now === lastGameMinute) return;
    const from = lastGameMinute;
    lastGameMinute = now;
    // Every minute in (from, now] fires, wrapping past midnight, so a fast clock can't skip a task.
    const crossed = (minute) => (from < now ? minute > from && minute <= now : minute > from || minute <= now);
    for (const task of tasks.values()) {
        if (task.kind !== "game" || !crossed(task.minuteOfDay)) continue;
        Promise.resolve()
            .then(() => task.fn())
            .catch((err) => log(task.resource, `game-time task '${task.name}' failed: ${err.stack || err.message}`, "error"));
    }
}

const scheduler = {
    every(resource, name, ms, fn) {
        const id = ++taskSeq;
        const timer = setInterval(() => {
            Promise.resolve()
                .then(() => fn())
                .catch((err) => log(resource, `task '${name}' failed: ${err.stack || err.message}`, "error"));
        }, ms);
        tasks.set(id, { id, resource, name, kind: "real", timer });
        return id;
    },

    dailyAtGameTime(resource, name, hour, minute, fn) {
        const id = ++taskSeq;
        tasks.set(id, { id, resource, name, kind: "game", minuteOfDay: hour * 60 + minute, fn });
        return id;
    },

    cancel: cancelTask,
};

// --- Helpers for feature resources -----------------------------------------------------------------

const rateLimits = new Map();

function rateLimit(player, key, ms) {
    let perPlayer = rateLimits.get(player.id);
    if (!perPlayer) {
        perPlayer = new Map();
        rateLimits.set(player.id, perPlayer);
    }
    const now = Date.now();
    const last = perPlayer.get(key) || 0;
    if (now - last < ms) return false;
    perPlayer.set(key, now);
    return true;
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

// --- Client requests ------------------------------------------------------------------------------

// Every client event is public: shape, rate and permission are checked here before a
// feature handler runs, and repeated failures are logged as probing.
const clientHandlers = new Map();
const wiredClientEvents = new Set();
const probes = new Map();
const PROBE_LOG_EVERY = 10;

function validate(schema, data, path = "payload") {
    if (!schema) return null;
    if (schema.optional && (data === undefined || data === null)) return null;
    switch (schema.type) {
        case "int":
            if (!Number.isInteger(data)) return `${path} must be a whole number`;
            break;
        case "number":
            if (typeof data !== "number" || !Number.isFinite(data)) return `${path} must be a number`;
            break;
        case "string":
            if (typeof data !== "string") return `${path} must be text`;
            if (data.length > (schema.maxLength || 256)) return `${path} is too long`;
            if (schema.pattern && !schema.pattern.test(data)) return `${path} has a bad format`;
            break;
        case "bool":
            if (typeof data !== "boolean") return `${path} must be true or false`;
            break;
        case "scalar":
            if (typeof data === "boolean") return null;
            if (typeof data !== "number" || !Number.isFinite(data)) return `${path} must be a number or true/false`;
            break;
        case "enum":
            if (!schema.values.includes(data)) return `${path} is not allowed`;
            return null;
        case "array": {
            if (!Array.isArray(data)) return `${path} must be a list`;
            if (data.length > (schema.maxItems || 50)) return `${path} has too many items`;
            for (let i = 0; i < data.length; i++) {
                const error = validate(schema.items, data[i], `${path}[${i}]`);
                if (error) return error;
            }
            return null;
        }
        case "object": {
            if (typeof data !== "object" || data === null || Array.isArray(data)) return `${path} must be an object`;
            const fields = schema.fields || {};
            for (const key of Object.keys(data)) if (!(key in fields)) return `${path}.${key} is not expected`;
            for (const [key, field] of Object.entries(fields)) {
                if (data[key] === undefined && !field.optional) return `${path}.${key} is missing`;
                const error = validate(field, data[key], `${path}.${key}`);
                if (error) return error;
            }
            return null;
        }
        default:
            return `schema for ${path} has unknown type '${schema.type}'`;
    }
    if (schema.min !== undefined && data < schema.min) return `${path} is too small`;
    if (schema.max !== undefined && data > schema.max) return `${path} is too large`;
    return null;
}

function recordProbe(player, eventName, reason) {
    const session = sessionOf(player);
    const key = session ? session.accountId : `player:${player.id}`;
    const count = (probes.get(key) || 0) + 1;
    probes.set(key, count);
    if (count === 1 || count % PROBE_LOG_EVERY === 0) {
        log(RES, `rejected client event '${eventName}' from ${player.nickname} (${key}): ${reason} [${count} total]`, "warn");
    }
}

function dispatchClient(eventName, player, data) {
    const entry = clientHandlers.get(eventName);
    if (!entry) return;
    const session = sessionOf(player);
    if (!session) return recordProbe(player, eventName, "no session");
    if (entry.permission && !groupHas(session.group, entry.permission)) return recordProbe(player, eventName, "no permission");
    if (entry.rateMs && !rateLimit(player, `client:${eventName}`, entry.rateMs)) return recordProbe(player, eventName, "rate limit");
    const error = validate(entry.schema, data);
    if (error) return recordProbe(player, eventName, error);
    Promise.resolve()
        .then(() => entry.handler(player, data))
        .catch((err) => log(entry.resource, `client event '${eventName}' failed: ${err.stack || err.message}`, "error"));
}

function onClient(resource, eventName, options, handler) {
    if (!eventName.startsWith(`${resource}:`)) throw new Error(`client event '${eventName}' must start with '${resource}:'`);
    clientHandlers.set(eventName, { resource, schema: options.schema || null, rateMs: options.rateMs || 0, permission: options.permission || null, handler });
    if (!wiredClientEvents.has(eventName)) {
        wiredClientEvents.add(eventName);
        Events.onClient(eventName, (player, data) => dispatchClient(eventName, player, data));
    }
}

// --- Target (third eye, like ox_target) -----------------------------------------------------------
// Hold Left Alt, look at something, click an option. The client only reports what it looks at; the
// server finds the real entity, checks distance and permissions, and runs the option. Resources add
// options for kinds of entity (player, vehicle, npc, prop) or for points in the world (a pump, a door).

const TARGET_KINDS = ["player", "vehicle", "npc", "prop", "point"];
const TARGET_MAX_RANGE_M = 10;
const TARGET_DEFAULT_DISTANCE_M = 2.5;
const NAME_PATTERN = /^[a-z0-9-]+:[A-Za-z0-9_.:#-]{1,96}$/;

const targetOptions = new Map();
const targetPoints = new Map();
const targetOffers = new Map();
let targetSeq = 0;

function checkTargetOption(resource, def) {
    if (!def || typeof def !== "object") throw new Error("target option must be an object");
    if (!NAME_PATTERN.test(def.name || "") || !def.name.startsWith(`${resource}:`)) throw new Error(`target option name '${def.name}' must look like '${resource}:something'`);
    if (typeof def.label !== "string" || !def.label) throw new Error(`target option '${def.name}' needs a label`);
    if (typeof def.onSelect !== "function") throw new Error(`target option '${def.name}' needs onSelect`);
}

function addTarget(resource, def) {
    checkTargetOption(resource, def);
    const kinds = def.point ? ["point"] : [].concat(def.kinds || []);
    if (!kinds.length || kinds.some((k) => !TARGET_KINDS.includes(k))) throw new Error(`target option '${def.name}': kinds must be from ${TARGET_KINDS.join(", ")}`);
    targetOptions.set(def.name, { ...def, resource, kinds, distance: def.distance || TARGET_DEFAULT_DISTANCE_M, order: def.order || 0 });
}

function addTargetPoint(resource, point) {
    if (!point || !NAME_PATTERN.test(point.name || "") || !point.name.startsWith(`${resource}:`)) throw new Error(`target point name '${point && point.name}' must look like '${resource}:something'`);
    const p = point.position;
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) throw new Error(`target point '${point.name}' needs a position`);
    targetPoints.set(point.name, { resource, name: point.name, label: point.label || "", position: { x: p.x, y: p.y, z: p.z }, radius: point.radius || 1.5, virtualWorld: point.virtualWorld || 0 });
    for (const [i, option] of (point.options || []).entries()) {
        addTarget(resource, { ...option, name: `${point.name}#${option.name ? option.name.split(":").pop() : i}`, point: point.name });
    }
}

function removeTargetPoint(name) {
    targetPoints.delete(name);
    for (const [key, option] of targetOptions) if (option.point === name) targetOptions.delete(key);
}

function distance3(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function findById(list, id) {
    return list ? list.filter((e) => e.id === id)[0] || null : null;
}

function wrapEntity(Kind, id) {
    try {
        if (typeof Kind !== "function") return null;
        const entity = new Kind(id);
        const position = entity.position;
        return position ? entity : null;
    } catch (err) {
        return null;
    }
}

// What the client says it looks at, turned into something real on the server. Positions always come
// from the server's own entity, never from the client (except to pick which point was aimed at).
function resolveTarget(player, aim) {
    const own = player.position;
    let target = null;
    if (aim.type === "player" && Number.isInteger(aim.networkId)) {
        const entity = onlinePlayers().find((p) => p.id === aim.networkId && p !== player);
        if (entity) target = { kind: "player", id: entity.id, entity, position: entity.position, label: entity.nickname };
    } else if (aim.type === "vehicle" && Number.isInteger(aim.networkId)) {
        const entity = findById(World.vehicles, aim.networkId);
        if (entity) target = { kind: "vehicle", id: entity.id, entity, position: entity.position, label: "Car" };
    } else if ((aim.type === "npc" || aim.type === "prop") && Number.isInteger(aim.networkId)) {
        const entity = wrapEntity(aim.type === "npc" ? globalThis.Npc : globalThis.Prop, aim.networkId);
        if (entity) target = { kind: aim.type, id: entity.id, entity, position: entity.position, label: entity.name || "" };
    }
    if (!target && aim.position) {
        let best = null;
        for (const point of targetPoints.values()) {
            if ((player.virtualWorld || 0) !== point.virtualWorld) continue;
            const d = distance3(point.position, aim.position);
            if (d <= point.radius && (!best || d < best.d)) best = { point, d };
        }
        if (best) target = { kind: "point", id: best.point.name, point: best.point.name, position: best.point.position, label: best.point.label };
    }
    if (!target || distance3(own, target.position) > TARGET_MAX_RANGE_M) return null;
    return target;
}

function targetOptionsFor(player, target) {
    const session = sessionOf(player);
    if (!session) return [];
    const d = distance3(player.position, target.position);
    const out = [];
    for (const option of targetOptions.values()) {
        if (!option.kinds.includes(target.kind)) continue;
        if (target.kind === "point" && option.point !== target.point) continue;
        if (d > option.distance) continue;
        if (option.permission && !groupHas(session.group, option.permission)) continue;
        if (option.canInteract) {
            try {
                if (!option.canInteract(player, target)) continue;
            } catch (err) {
                log(option.resource, `target '${option.name}' canInteract failed: ${err.message}`, "warn");
                continue;
            }
        }
        out.push(option);
    }
    return out.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

const TARGET_AIM_SCHEMA = {
    type: "object",
    fields: {
        type: { type: "enum", values: ["player", "vehicle", "npc", "prop", "ped", "object", "world", "none"] },
        networkId: { type: "int", optional: true, min: 0 },
        position: { type: "object", optional: true, fields: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } } },
    },
};

function wireTarget() {
    onClient(RES, `${RES}:targetAim`, { rateMs: 60, schema: TARGET_AIM_SCHEMA }, (player, aim) => {
        const target = aim.type === "none" ? null : resolveTarget(player, aim);
        const options = target ? targetOptionsFor(player, target) : [];
        const seq = ++targetSeq;
        targetOffers.set(player.id, { seq, aim, target, options });
        player.emit(`${RES}:targetOptions`, JSON.stringify({
            seq,
            title: target ? String(target.label || "") : "",
            options: options.map((o) => ({ label: o.label, icon: o.icon || "" })),
        }));
    });

    onClient(RES, `${RES}:targetSelect`, { rateMs: 300, schema: { type: "object", fields: { seq: { type: "int", min: 0 }, index: { type: "int", min: 0, max: 50 } } } }, (player, { seq, index }) => {
        const offer = targetOffers.get(player.id);
        if (!offer || offer.seq !== seq || !offer.options[index]) return recordProbe(player, `${RES}:targetSelect`, "no such option on offer");
        const option = offer.options[index];
        targetOffers.delete(player.id);
        const target = resolveTarget(player, offer.aim);
        if (!target || !targetOptionsFor(player, target).includes(option)) return notify(player, "You're not close enough any more.");
        Promise.resolve()
            .then(() => option.onSelect(player, target))
            .catch((err) => log(option.resource, `target '${option.name}' failed: ${err.stack || err.message}`, "error"));
    });
}

function registerTargetBuiltins() {
    addTarget(RES, {
        name: `${RES}:whois`,
        kinds: ["player"],
        label: "Who is this? (staff)",
        permission: "staff.see",
        distance: 8,
        order: 100,
        onSelect(player, target) {
            const session = sessionOf(target.entity);
            reply(player, `${target.entity.nickname}: id ${target.entity.id}${session ? `, account ${session.accountId}, group ${session.group}` : ""}`);
        },
    });
    addTarget(RES, {
        name: `${RES}:vehicleinfo`,
        kinds: ["vehicle"],
        label: "Car details (staff)",
        permission: "staff.see",
        distance: 8,
        order: 100,
        onSelect(player, target) {
            const v = target.entity;
            const read = (fn) => {
                try {
                    return fn();
                } catch (err) {
                    return "?";
                }
            };
            reply(player, `Vehicle ${v.id}: model ${v.model}, fuel ${read(() => v.getFuel())}, engine ${read(() => (v.getEngine() ? "on" : "off"))}, locked ${read(() => v.locked)}`);
        },
    });
}

// --- Hitboxes: invisible boxes that bullets and thrown weapons hit ------------------------------------
// A resource puts a box somewhere (inside a shop, on a lock, a range target). The server works out hits
// itself: a fired bullet is a line from the shooter along the reported direction, a throw (Molotov,
// grenade) counts when it's thrown towards a box close enough. Damage follows the weapon's own curve.
// The server can't see walls, so hits only count within range of the box (see docs for this limit).

const HITBOX_DEFAULT_RANGE_M = 60;
const HITBOX_THROW_RANGE_M = 25;
const HITBOX_THROW_CONE_DEG = 30;
const HITBOX_THROW_DAMAGE = 150;
const HITBOX_ORIGIN_SLACK_M = 4;
const hitboxes = new Map();

function addHitbox(resource, box) {
    if (!box || !NAME_PATTERN.test(box.name || "") || !box.name.startsWith(`${resource}:`)) throw new Error(`hitbox name '${box && box.name}' must look like '${resource}:something'`);
    const p = box.position;
    const size = box.size || { x: 2, y: 2, z: 2 };
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) throw new Error(`hitbox '${box.name}' needs a position`);
    if (![size.x, size.y, size.z].every((n) => Number.isFinite(n) && n > 0)) throw new Error(`hitbox '${box.name}' needs a positive size`);
    if (typeof box.onHit !== "function") throw new Error(`hitbox '${box.name}' needs onHit`);
    hitboxes.set(box.name, {
        resource,
        name: box.name,
        position: { x: p.x, y: p.y, z: p.z },
        half: { x: size.x / 2, y: size.y / 2, z: size.z / 2 },
        heading: ((box.heading || 0) * Math.PI) / 180,
        virtualWorld: box.virtualWorld || 0,
        label: String(box.label || box.name),
        maxRange: box.maxRange || HITBOX_DEFAULT_RANGE_M,
        throwRange: box.throwRange || HITBOX_THROW_RANGE_M,
        onHit: box.onHit,
    });
}

// Where along the ray (origin + t * dir) it enters the box, or null. The box turns around Z by heading.
function rayHitsBox(origin, dir, box) {
    const cos = Math.cos(-box.heading);
    const sin = Math.sin(-box.heading);
    const rel = { x: origin.x - box.position.x, y: origin.y - box.position.y, z: origin.z - box.position.z };
    const o = { x: rel.x * cos - rel.y * sin, y: rel.x * sin + rel.y * cos, z: rel.z };
    const d = { x: dir.x * cos - dir.y * sin, y: dir.x * sin + dir.y * cos, z: dir.z };
    let tMin = 0;
    let tMax = Infinity;
    for (const axis of ["x", "y", "z"]) {
        const h = box.half[axis];
        if (Math.abs(d[axis]) < 1e-9) {
            if (o[axis] < -h || o[axis] > h) return null;
            continue;
        }
        let t1 = (-h - o[axis]) / d[axis];
        let t2 = (h - o[axis]) / d[axis];
        if (t1 > t2) [t1, t2] = [t2, t1];
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return null;
    }
    return tMin;
}

// The weapon's own falloff: near up to range1, mid at range1, far at range2, nothing at maxRange.
function bulletDamage(weaponId, distance) {
    let curve = null;
    try {
        curve = typeof Weapon !== "undefined" ? Weapon.getBaseDamage(weaponId) : null;
    } catch (err) {
        curve = null;
    }
    if (!curve) return 0;
    const lerp = (a, b, f) => a + (b - a) * Math.min(1, Math.max(0, f));
    let power;
    if (distance <= curve.range1) power = lerp(curve.near, curve.mid, distance / Math.max(curve.range1, 1e-6));
    else if (distance <= curve.range2) power = lerp(curve.mid, curve.far, (distance - curve.range1) / Math.max(curve.range2 - curve.range1, 1e-6));
    else if (distance <= curve.maxRange) power = lerp(curve.far, 0, (distance - curve.range2) / Math.max(curve.maxRange - curve.range2, 1e-6));
    else power = 0;
    let multiplier = 1;
    try {
        multiplier = Weapon.getDamageMultiplier(weaponId);
    } catch (err) {
        multiplier = 1;
    }
    return Math.max(0, power * multiplier);
}

function unit(v) {
    const length = Math.hypot(v.x, v.y, v.z);
    return length > 0 ? { x: v.x / length, y: v.y / length, z: v.z / length } : null;
}

function deliverHit(box, player, info) {
    Promise.resolve()
        .then(() => box.onHit(player, info))
        .catch((err) => log(box.resource, `hitbox '${box.name}' onHit failed: ${err.stack || err.message}`, "error"));
}

function onWeaponFire(player, weaponId, origin, direction) {
    if (!hitboxes.size || !sessionOf(player)) return;
    const own = player.position;
    // The client reports where the shot starts; it must be the shooter, give or take the arm and camera.
    if (!origin || distance3(origin, own) > HITBOX_ORIGIN_SLACK_M) return;
    const dir = unit(direction || {});
    if (!dir) return;
    let best = null;
    for (const box of hitboxes.values()) {
        if ((player.virtualWorld || 0) !== box.virtualWorld) continue;
        if (distance3(own, box.position) > box.maxRange) continue;
        const t = rayHitsBox(origin, dir, box);
        if (t !== null && t <= box.maxRange && (!best || t < best.t)) best = { box, t };
    }
    if (!best) return;
    const point = { x: origin.x + dir.x * best.t, y: origin.y + dir.y * best.t, z: origin.z + dir.z * best.t };
    deliverHit(best.box, player, { kind: "bullet", weaponId, damage: bulletDamage(weaponId, best.t), distance: best.t, point });
}

function onWeaponThrow(player, weaponId, direction) {
    if (!hitboxes.size || !sessionOf(player)) return;
    const own = player.position;
    const dir = unit({ x: (direction || {}).x || 0, y: (direction || {}).y || 0, z: 0 });
    let best = null;
    for (const box of hitboxes.values()) {
        if ((player.virtualWorld || 0) !== box.virtualWorld) continue;
        const d = distance3(own, box.position);
        if (d > box.throwRange) continue;
        const toBox = unit({ x: box.position.x - own.x, y: box.position.y - own.y, z: 0 });
        const close = d < 3;
        const angle = dir && toBox ? (Math.acos(Math.min(1, Math.max(-1, dir.x * toBox.x + dir.y * toBox.y))) * 180) / Math.PI : 180;
        if (!close && angle > HITBOX_THROW_CONE_DEG) continue;
        if (!best || d < best.d) best = { box, d };
    }
    if (best) deliverHit(best.box, player, { kind: "throw", weaponId, damage: HITBOX_THROW_DAMAGE, distance: best.d, point: { ...best.box.position } });
}

// --- /boxes: draw hitboxes and third-eye spots for staff -----------------------------------------------
// Only staff who turned it on get the boxes near them, once a second; their client draws the wireframes.

const DEBUG_RANGE_M = 80;
const DEBUG_EVERY_MS = 1000;
const debugViewers = new Set();
let debugTimer = null;

function debugBoxesFor(player) {
    const own = player.position;
    const world = player.virtualWorld || 0;
    const boxes = [];
    for (const box of hitboxes.values()) {
        if (box.virtualWorld !== world || distance3(own, box.position) > DEBUG_RANGE_M) continue;
        boxes.push({ label: box.label, center: box.position, half: box.half, heading: box.heading, color: "#e0533d" });
    }
    for (const point of targetPoints.values()) {
        if (point.virtualWorld !== world || distance3(own, point.position) > DEBUG_RANGE_M) continue;
        const r = point.radius;
        boxes.push({ label: point.label || point.name, center: point.position, half: { x: r, y: r, z: r }, heading: 0, color: "#c9a24a" });
    }
    return boxes;
}

function sendDebugBoxes() {
    for (const player of onlinePlayers()) {
        if (!debugViewers.has(player.id)) continue;
        player.emit(`${RES}:debugBoxes`, JSON.stringify({ on: true, boxes: debugBoxesFor(player) }));
    }
}

function setDebugBoxes(player, on) {
    if (!!on !== debugViewers.has(player.id)) toggleDebugBoxes(player);
    else if (on) sendDebugBoxes();
}

function toggleDebugBoxes(player) {
    if (debugViewers.has(player.id)) {
        debugViewers.delete(player.id);
        player.emit(`${RES}:debugBoxes`, JSON.stringify({ on: false, boxes: [] }));
    } else {
        debugViewers.add(player.id);
        sendDebugBoxes();
    }
    if (debugViewers.size && !debugTimer) debugTimer = setInterval(sendDebugBoxes, DEBUG_EVERY_MS);
    if (!debugViewers.size && debugTimer) {
        clearInterval(debugTimer);
        debugTimer = null;
    }
    return debugViewers.has(player.id);
}

Events.on("playerWeaponFire", (player, weaponId, origin, direction) => onWeaponFire(player, weaponId, origin, direction));
Events.on("playerWeaponThrow", (player, weaponId, direction) => onWeaponThrow(player, weaponId, direction));

const pendingRequests = new Map();
let requestSeq = 0;

function request(player, eventName, payload = {}, timeoutMs = 5000) {
    const token = ++requestSeq;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingRequests.delete(token);
            reject(new Error(`no reply to '${eventName}' from ${player.nickname} within ${timeoutMs} ms`));
        }, timeoutMs);
        pendingRequests.set(token, { playerId: player.id, resolve, timer });
        player.emit(eventName, JSON.stringify({ ...payload, token }));
    });
}

function handleReply(player, reply) {
    if (!reply || !Number.isInteger(reply.token)) return recordProbe(player, "inv-core:reply", "bad reply");
    const pending = pendingRequests.get(reply.token);
    if (!pending || pending.playerId !== player.id) return recordProbe(player, "inv-core:reply", "unknown token");
    clearTimeout(pending.timer);
    pendingRequests.delete(reply.token);
    pending.resolve(reply.data);
}

// A resource that draws notifications (inv-notifications) takes these over; otherwise the native HUD line.
let notifier = null;

function notify(player, text, seconds = 4, options = {}) {
    if (notifier) {
        try {
            return notifier.fn(player, String(text), { duration: seconds * 1000, ...options });
        } catch (err) {
            log(notifier.resource, `notifier failed: ${err.message}`, "warn");
        }
    }
    player.emit("inv-core:notify", JSON.stringify({ text: String(text).slice(0, 200), seconds }));
}

// Money and pocket owner for a player. inv-characters will answer "character:<id>"; until then the account is the owner.
let ownerResolver = null;

function ownerOf(player) {
    if (ownerResolver) {
        const owner = ownerResolver.fn(player);
        if (owner) return owner;
        return null;
    }
    const session = sessionOf(player);
    return session ? `account:${session.accountId}` : null;
}

// --- Licences ---------------------------------------------------------------------------------------
// Papers a money owner holds (an account today, a character once inv-characters exists). Staff issue
// them for now; the police will. Other resources ask with licenses.has() (online players are cached).

const LICENSE_TYPES = {
    firearms: "Pistol permit (Sullivan Law)",
    hunting: "Hunting license",
    driving: "Driver's license",
};
const licenseCache = new Map();

async function loadLicenses(owner) {
    const rows = await db.query("SELECT type FROM inv_licenses WHERE owner = ?", [owner]);
    const set = new Set(rows.map((r) => r.type));
    licenseCache.set(owner, set);
    return set;
}

function checkLicenseType(type) {
    if (!LICENSE_TYPES[type]) throw new Error(`unknown licence '${type}' (${Object.keys(LICENSE_TYPES).join(", ")})`);
}

const licenses = {
    types: () => ({ ...LICENSE_TYPES }),

    // Synchronous, for online players (loaded when their session opens).
    hasCached(player, type) {
        const owner = ownerOf(player);
        const set = owner && licenseCache.get(owner);
        return !!set && set.has(type);
    },

    async has(owner, type) {
        checkLicenseType(type);
        const set = licenseCache.get(owner) || (await loadLicenses(owner));
        return set.has(type);
    },

    async list(owner) {
        const set = licenseCache.get(owner) || (await loadLicenses(owner));
        return [...set];
    },

    async grant(owner, type, actor) {
        checkLicenseType(type);
        await db.execute(
            "INSERT INTO inv_licenses (owner, type, issued_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE issued_by = VALUES(issued_by)",
            [owner, type, String(actor).slice(0, 64)]
        );
        await loadLicenses(owner);
        log(RES, `${owner} got licence '${type}' from ${actor}`, "audit");
        Events.emit("inv-core:licenseChanged", owner, type, true);
    },

    async revoke(owner, type, actor) {
        checkLicenseType(type);
        await db.execute("DELETE FROM inv_licenses WHERE owner = ? AND type = ?", [owner, type]);
        await loadLicenses(owner);
        log(RES, `${owner} lost licence '${type}' (${actor})`, "audit");
        Events.emit("inv-core:licenseChanged", owner, type, false);
    },
};

// --- Built-in commands -----------------------------------------------------------------------------

function registerBuiltins() {
    registerCommand(RES, "help", {
        permission: "cmd.help",
        help: "List the commands you can use",
        handler(player) {
            const session = sessionOf(player);
            const lines = [...commands.values()]
                .filter((command) => groupHas(session.group, command.permission))
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((command) => `${usageOf(command)}${command.help ? " - " + command.help : ""}`);
            for (const line of lines) reply(player, line);
        },
    });

    registerCommand(RES, "whoami", {
        permission: "cmd.help",
        help: "Show your account id and staff group",
        handler(player) {
            const session = sessionOf(player);
            reply(player, `Account ${session.accountId}, group ${session.group}`);
        },
    });

    registerCommand(RES, "boxes", {
        permission: "staff.see",
        help: "Show or hide hitboxes (red) and third-eye spots (gold) within 80 m",
        handler(player) {
            reply(player, toggleDebugBoxes(player) ? "Boxes shown: red are hitboxes, gold are third-eye spots. /boxes again hides them." : "Boxes hidden.");
        },
    });

    registerCommand(RES, "license", {
        permission: "staff.license",
        help: `Give or take papers: /license <player> give|take|list [${Object.keys(LICENSE_TYPES).join("|")}]`,
        args: [
            { name: "player", type: "player" },
            { name: "action", type: "string", choices: ["give", "take", "list"] },
            { name: "type", type: "string", optional: true },
        ],
        async handler(player, { player: target, action, type }) {
            const owner = ownerOf(target);
            if (!owner) return reply(player, "That player has no papers yet.");
            if (action === "list") {
                const held = await licenses.list(owner);
                return reply(player, held.length ? `${target.nickname}: ${held.map((t) => LICENSE_TYPES[t] || t).join(", ")}` : `${target.nickname} holds no papers.`);
            }
            if (!LICENSE_TYPES[type]) return reply(player, `Which one? ${Object.keys(LICENSE_TYPES).join(", ")}`);
            if (action === "give") await licenses.grant(owner, type, actorOf(player));
            else await licenses.revoke(owner, type, actorOf(player));
            reply(player, `${target.nickname} ${action === "give" ? "now holds" : "no longer holds"} a ${LICENSE_TYPES[type]}.`);
            notify(target, action === "give" ? `You were issued a ${LICENSE_TYPES[type]}.` : `Your ${LICENSE_TYPES[type]} was taken away.`);
        },
    });

    registerCommand(RES, "setgroup", {
        permission: "staff.setgroup",
        help: "Set a staff group",
        args: [
            { name: "account", type: "account" },
            { name: "group", type: "string", choices: STAFF_GROUPS.map((g) => g.id) },
        ],
        async handler(player, { account, group }) {
            const mine = sessionOf(player).group;
            if (groupRank(group) >= groupRank(mine) && mine !== "owner") {
                reply(player, "You can only grant groups below your own.");
                return;
            }
            await core.setGroup(account, group, actorOf(player));
            reply(player, `${account} is now ${group}.`);
        },
    });

    registerCommand(RES, "allowlist", {
        permission: "staff.allowlist",
        help: "Add or remove an account from the allowlist",
        args: [
            { name: "action", type: "string", choices: ["add", "remove"] },
            { name: "account", type: "account" },
            { name: "note", type: "rest", optional: true },
        ],
        async handler(player, { action, account, note }) {
            if (action === "add") {
                await core.allow(account, actorOf(player), note || "");
                reply(player, `${account} added to the allowlist.`);
            } else {
                await core.disallow(account);
                reply(player, `${account} removed from the allowlist.`);
            }
        },
    });

    registerCommand(RES, "kick", {
        permission: "staff.kick",
        help: "Kick a player",
        args: [
            { name: "player", type: "player" },
            { name: "reason", type: "rest" },
        ],
        handler(player, { player: target, reason }) {
            target.kick(reason);
            reply(player, `Kicked ${target.nickname}.`);
        },
    });

    registerCommand(RES, "ban", {
        permission: "staff.ban",
        help: "Ban an account for some hours (0 = permanent)",
        args: [
            { name: "account", type: "account" },
            { name: "hours", type: "int" },
            { name: "reason", type: "rest" },
        ],
        async handler(player, { account, hours, reason }) {
            if (hours < 0) {
                reply(player, "Hours must be 0 or more.");
                return;
            }
            const until = await core.ban(account, hours, reason, actorOf(player));
            reply(player, `${account} banned until ${formatUntil(until)}.`);
        },
    });

    registerCommand(RES, "unban", {
        permission: "staff.ban",
        help: "Lift a ban",
        args: [{ name: "account", type: "account" }],
        async handler(player, { account }) {
            await core.unban(account, actorOf(player));
            reply(player, `${account} unbanned.`);
        },
    });
}

// Console: the owner's way in before any staff exists in the game.
function handleConsole(command, args) {
    if (command !== "inv") return;
    const [action, ...rest] = args;
    const done = (message) => log(RES, message);
    const fail = (err) => log(RES, `console '${args.join(" ")}' failed: ${err.message}`, "error");
    switch (action) {
        case "setgroup": {
            const [accountId, group] = rest;
            if (!ACCOUNT_ID_PATTERN.test(accountId || "") || !groupIndex.has(group)) {
                done(`usage: inv setgroup <accountId> <${STAFF_GROUPS.map((g) => g.id).join("|")}>`);
                return;
            }
            core.setGroup(accountId.toLowerCase(), group, "console").then(() => done(`${accountId} is now ${group}`), fail);
            return;
        }
        case "allow":
        case "disallow": {
            const [accountId] = rest;
            if (!ACCOUNT_ID_PATTERN.test(accountId || "")) {
                done(`usage: inv ${action} <accountId>`);
                return;
            }
            const run = action === "allow" ? core.allow(accountId.toLowerCase(), "console", "") : core.disallow(accountId.toLowerCase());
            run.then(() => done(`${accountId} ${action === "allow" ? "added to" : "removed from"} the allowlist`), fail);
            return;
        }
        case "unban": {
            const [accountId] = rest;
            if (!ACCOUNT_ID_PATTERN.test(accountId || "")) {
                done("usage: inv unban <accountId>");
                return;
            }
            core.unban(accountId.toLowerCase(), "console").then(() => done(`${accountId} unbanned`), fail);
            return;
        }
        case "players":
            for (const session of sessions.values()) done(`${session.player.id} ${session.name} ${session.accountId} ${session.group}`);
            done(`${sessions.size} online`);
            return;
        default:
            done("inv commands: setgroup <accountId> <group> | allow <accountId> | disallow <accountId> | unban <accountId> | players");
    }
}

// --- Public API ------------------------------------------------------------------------------------

const core = {
    version: "0.1.0",
    log,
    money,
    licenses,
    scheduler,
    // Third eye: target.add(resource, { name, kinds, label, distance, permission, canInteract, onSelect }),
    // target.addPoint(resource, { name, position, radius, label, options: [...] }), remove / removePoint.
    // Invisible boxes that bullets and thrown weapons hit: hitbox.add(resource, { name, position, size,
    // heading, maxRange, throwRange, virtualWorld, onHit(player, { kind, weaponId, damage, distance, point }) }).
    hitbox: {
        add: addHitbox,
        remove(resource, name) {
            const box = hitboxes.get(name);
            if (box && box.resource === resource) hitboxes.delete(name);
        },
        list: (resource) => [...hitboxes.values()].filter((b) => !resource || b.resource === resource).map((b) => b.name),
        // Turn the /boxes drawing on or off for one player (editors use it while placing boxes).
        show: setDebugBoxes,
    },
    target: {
        add: addTarget,
        remove(resource, name) {
            const option = targetOptions.get(name);
            if (option && option.resource === resource) targetOptions.delete(name);
        },
        addPoint: addTargetPoint,
        removePoint(resource, name) {
            const point = targetPoints.get(name);
            if (point && point.resource === resource) removeTargetPoint(name);
        },
    },
    rateLimit,
    distance,
    findPlayer,
    reply,

    ready() {
        return coreReadyPromise;
    },

    isReady() {
        return coreReady;
    },

    getSession(player) {
        const session = sessionOf(player);
        return session ? { accountId: session.accountId, group: session.group, name: session.name, since: session.since } : null;
    },

    getAccountId(player) {
        const session = sessionOf(player);
        return session ? session.accountId : null;
    },

    getPlayerByAccount(accountId) {
        for (const session of sessions.values()) if (session.accountId === accountId) return session.player;
        return null;
    },

    // inv-notifications calls this so every core.notify uses its cards: fn(player, text, { duration, type, title }).
    setNotifier(resource, fn) {
        notifier = fn ? { resource, fn } : null;
    },

    // Non-secret keys of inv.config.json, for resources with their own switches.
    getSetting(name) {
        return SECRET_SETTINGS.has(name) ? undefined : config[name];
    },

    hasPermission(player, permission) {
        const session = sessionOf(player);
        return !!session && groupHas(session.group, permission);
    },

    staffGroups: STAFF_GROUPS.map((group) => group.id),

    async setGroup(accountId, group, actor) {
        if (!groupIndex.has(group)) throw new Error(`unknown group '${group}'`);
        await db.execute(
            `INSERT INTO inv_accounts (account_id, staff_group) VALUES (?, ?)
             ON DUPLICATE KEY UPDATE staff_group = VALUES(staff_group)`,
            [accountId, group]
        );
        for (const session of sessions.values()) if (session.accountId === accountId) session.group = group;
        log(RES, `${accountId} set to group ${group} by ${actor}`, "audit");
    },

    async allow(accountId, actor, note) {
        await db.execute(
            "INSERT INTO inv_allowlist (account_id, added_by, note) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE note = VALUES(note)",
            [accountId, actor, String(note || "").slice(0, 255)]
        );
        log(RES, `${accountId} allowlisted by ${actor}`, "audit");
    },

    async disallow(accountId) {
        await db.execute("DELETE FROM inv_allowlist WHERE account_id = ?", [accountId]);
    },

    async ban(accountId, hours, reason, actor) {
        const until = hours === 0 ? new Date("9999-12-31T00:00:00Z") : new Date(Date.now() + hours * 3600 * 1000);
        await db.execute(
            `INSERT INTO inv_accounts (account_id, banned_until, ban_reason, banned_by) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE banned_until = VALUES(banned_until), ban_reason = VALUES(ban_reason), banned_by = VALUES(banned_by)`,
            [accountId, until, String(reason).slice(0, 255), actor]
        );
        const online = core.getPlayerByAccount(accountId);
        if (online) online.kick(`Banned until ${formatUntil(until)}: ${reason}`);
        log(RES, `${accountId} banned until ${formatUntil(until)} by ${actor}: ${reason}`, "audit");
        return until;
    },

    async unban(accountId, actor) {
        await db.execute("UPDATE inv_accounts SET banned_until = NULL, ban_reason = NULL, banned_by = NULL WHERE account_id = ?", [accountId]);
        log(RES, `${accountId} unbanned by ${actor}`, "audit");
    },

    registerCommand,
    runCommand,
    onClient,
    request,
    validate,
    notify,
    ownerOf,
    syncCash,

    setOwnerResolver(resource, fn) {
        ownerResolver = { resource, fn };
    },
};

Exports.register("core", core);

// --- Events ----------------------------------------------------------------------------------------

Events.on("playerConnecting", (connection) => admit(connection));

Events.on("playerConnect", (player) => {
    coreReadyPromise
        .then(() => openSession(player, true))
        .catch((err) => log(RES, `session open failed for ${player.nickname}: ${err.stack || err.message}`, "error"));
});

Events.on("playerDisconnect", (player) => {
    targetOffers.delete(player.id);
    debugViewers.delete(player.id);
    closeSession(player).catch((err) => log(RES, `session close failed: ${err.message}`, "warn"));
});

Events.on("playerCommand", (player, command, args) => {
    runCommand(player, command, args).catch((err) => log(RES, `command dispatch failed: ${err.stack || err.message}`, "error"));
});

Events.on("consoleCommand", (command, args) => handleConsole(command, args || []));

Events.onClient("inv-core:reply", (player, reply) => handleReply(player, reply));

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    log(RES, `starting on Node ${process.versions.node}, allowlist ${settings.allowlist ? "on" : "off"}, nametags ${settings.nametags ? "on" : "off"}`);
    registerBuiltins();
    wireTarget();
    registerTargetBuiltins();
    clockTimer = setInterval(tickGameClock, GAME_CLOCK_POLL_MS);
    db.ready()
        .then(() => db.migrate(RES, MIGRATIONS))
        .then(async () => {
            coreReady = true;
            resolveCoreReady();
            for (const player of onlinePlayers()) {
                if (!sessions.has(player.id)) await openSession(player);
            }
            log(RES, "ready");
        })
        .catch((err) => log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) {
        if (clockTimer) clearInterval(clockTimer);
        for (const id of [...tasks.keys()]) cancelTask(id);
        sessions.clear();
        return;
    }
    unregisterResource(resourceName);
    if (notifier && notifier.resource === resourceName) notifier = null;
});
