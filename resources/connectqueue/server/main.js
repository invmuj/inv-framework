// Join queue for M2O, after the FiveM ConnectQueue idea: priority power, reconnect grace, a settle delay on start.
// Keys on player.accountId (proven by the client's key); Steam ids are self-reported in M2O and never used here.

const RES = "connectqueue";
const CONFIG_FILE = "queue.config.json";
const TICK_MS = 1000;
const UPDATE_EVERY_MS = 3000;
const ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/i;

const fs = require("fs");
const path = require("path");

const DEFAULTS = {
    maxPlayers: 32,
    priority: {},
    priorityOnly: false,
    graceSeconds: 480,
    gracePower: 50,
    joinDelaySeconds: 30,
    connectTimeoutSeconds: 600,
    messages: {
        waiting: "You are {pos} of {total} in line for Empire Bay. Waiting {time}.",
        starting: "The city is waking up. You are {pos} of {total} in line.",
        joining: "Your turn. Heading into Empire Bay...",
        priorityOnly: "This server only lets in players on its list. Your account id: {account}",
        noAccount: "Your game could not prove its account. Restart the game and try again.",
    },
};

// World.players / World.vehicles are engine collections with .filter() but no iterator: copy them into real arrays.
function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function log(message) {
    console.log(message);
}

function findConfig() {
    let dir = process.cwd();
    for (let i = 0; i < 3; i++) {
        const file = path.join(dir, CONFIG_FILE);
        if (fs.existsSync(file)) return file;
        dir = path.dirname(dir);
    }
    return path.join(process.cwd(), CONFIG_FILE);
}

const configPath = findConfig();
let config = loadConfig();

function loadConfig() {
    if (!fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, JSON.stringify(DEFAULTS, null, 2) + "\n", "utf8");
        log(`wrote default ${configPath}; set maxPlayers to match the server`);
        return JSON.parse(JSON.stringify(DEFAULTS));
    }
    const loaded = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^﻿/, ""));
    return { ...DEFAULTS, ...loaded, messages: { ...DEFAULTS.messages, ...(loaded.messages || {}) } };
}

function saveConfig() {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
}

function format(template, values) {
    return template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
}

const queue = [];
const connecting = new Map();
const grace = new Map();
const accountOfPlayer = new Map();
let joinDelayUntil = Date.now() + config.joinDelaySeconds * 1000;
let ticker = null;

function powerOf(accountId) {
    const fixed = Number(config.priority[accountId]) || 0;
    const temp = grace.get(accountId);
    const graced = temp && temp.until > Date.now() ? temp.power : 0;
    return Math.max(fixed, graced);
}

function waited(ms) {
    const seconds = Math.floor(ms / 1000);
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function release(entry) {
    const index = queue.indexOf(entry);
    if (index >= 0) queue.splice(index, 1);
    entry.resolve();
}

function tick() {
    const now = Date.now();
    for (const [accountId, admittedAt] of connecting) {
        if (now - admittedAt > config.connectTimeoutSeconds * 1000) connecting.delete(accountId);
    }
    for (const [accountId, temp] of grace) if (temp.until <= now) grace.delete(accountId);
    for (const entry of [...queue]) if (!entry.connection.isPending()) release(entry);

    queue.sort((a, b) => b.power - a.power || a.joinedAt - b.joinedAt);
    let free = config.maxPlayers - onlinePlayers().length - connecting.size;
    while (free > 0 && queue.length > 0 && now >= joinDelayUntil) {
        const entry = queue[0];
        entry.connection.update(config.messages.joining);
        connecting.set(entry.accountId, now);
        log(`admitting ${entry.name} (${entry.accountId}) power ${entry.power} after ${waited(now - entry.joinedAt)}`);
        release(entry);
        free--;
    }

    queue.forEach((entry, index) => {
        if (now - entry.lastUpdate < UPDATE_EVERY_MS) return;
        entry.lastUpdate = now;
        const template = now < joinDelayUntil ? config.messages.starting : config.messages.waiting;
        entry.connection.update(format(template, { pos: index + 1, total: queue.length, time: waited(now - entry.joinedAt) }));
    });
}

function enqueue(connection) {
    const accountId = String(connection.accountId || "").toLowerCase();
    if (!ACCOUNT_ID_PATTERN.test(accountId)) {
        connection.reject(config.messages.noAccount);
        return Promise.resolve();
    }
    const power = powerOf(accountId);
    if (config.priorityOnly && power <= 0) {
        connection.reject(format(config.messages.priorityOnly, { account: accountId }));
        return Promise.resolve();
    }
    const duplicate = queue.find((entry) => entry.accountId === accountId);
    if (duplicate) release(duplicate);
    return new Promise((resolve) => {
        queue.push({ connection, accountId, name: connection.nickname || connection.name || "", power, joinedAt: Date.now(), lastUpdate: 0, resolve });
        tick();
    });
}

const api = {
    size: () => queue.length,
    connectingCount: () => connecting.size,
    list: () => queue.map((entry, index) => ({ position: index + 1, accountId: entry.accountId, name: entry.name, power: entry.power, waitedMs: Date.now() - entry.joinedAt })),
    addPriority(accountId, power, seconds) {
        if (!ACCOUNT_ID_PATTERN.test(accountId)) throw new Error("accountId must be 32 hex characters");
        if (seconds) {
            grace.set(accountId.toLowerCase(), { power, until: Date.now() + seconds * 1000 });
        } else {
            config.priority[accountId.toLowerCase()] = power;
            saveConfig();
        }
    },
    removePriority(accountId) {
        delete config.priority[accountId.toLowerCase()];
        grace.delete(accountId.toLowerCase());
        saveConfig();
    },
};

Exports.register("queue", api);

Events.on("playerConnecting", (connection) => enqueue(connection));

Events.on("playerConnect", (player) => {
    const accountId = String(player.accountId || "").toLowerCase();
    accountOfPlayer.set(player.id, accountId);
    connecting.delete(accountId);
});

Events.on("playerDisconnect", (player) => {
    const accountId = accountOfPlayer.get(player.id);
    accountOfPlayer.delete(player.id);
    if (accountId && config.graceSeconds > 0) grace.set(accountId, { power: config.gracePower, until: Date.now() + config.graceSeconds * 1000 });
});

Events.on("consoleCommand", (command, args) => {
    if (command !== "queue") return;
    const [action, accountId, value] = args || [];
    try {
        switch (action) {
            case "priority":
                api.addPriority(accountId, Number(value) || 100);
                log(`${accountId} priority ${Number(value) || 100}`);
                return;
            case "unpriority":
                api.removePriority(accountId);
                log(`${accountId} priority removed`);
                return;
            case "reload":
                config = loadConfig();
                log("config reloaded");
                return;
            default:
                for (const entry of api.list()) log(`${entry.position}. ${entry.name} ${entry.accountId} power ${entry.power} waited ${waited(entry.waitedMs)}`);
                log(`${queue.length} waiting, ${connecting.size} joining, ${onlinePlayers().length}/${config.maxPlayers} online. Commands: queue [priority <accountId> <power> | unpriority <accountId> | reload]`);
        }
    } catch (err) {
        log(`console '${(args || []).join(" ")}' failed: ${err.message}`);
    }
});

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    joinDelayUntil = Date.now() + config.joinDelaySeconds * 1000;
    for (const player of onlinePlayers()) accountOfPlayer.set(player.id, String(player.accountId || "").toLowerCase());
    ticker = setInterval(tick, TICK_MS);
    log(`ready: max ${config.maxPlayers}, ${Object.keys(config.priority).length} priority account(s), grace ${config.graceSeconds}s${config.priorityOnly ? ", priority only" : ""}`);
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName !== RES) return;
    if (ticker) clearInterval(ticker);
    for (const entry of [...queue]) release(entry);
});
