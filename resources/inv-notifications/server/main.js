const RES = "inv-notifications";
const TYPES = ["info", "success", "warning", "error", "money"];
const POSITIONS = ["top-right", "top-left", "top", "bottom-right", "bottom-left", "bottom", "middle-right", "middle-left"];
const MAX_TEXT = 500;
const MAX_TITLE = 40;
const MAX_DURATION_MS = 60000;

const core = Exports.get("inv-core", "core");

// Period notification cards (from the INV notification mockup). One call from any resource:
//   const notify = Exports.get("inv-notifications", "notify");
//   notify.success(player, "Tank's full.");
//   notify.send(player, "~r~Raid~s~ on Freddy's!", { type: "warning", title: "Word on the street", duration: 8000 });
// Colour codes: ~r~ red, ~g~ green, ~b~ blue, ~y~ yellow, ~o~ orange, ~p~ purple, ~c~ grey, ~h~ bold,
// ~s~ reset, ~n~ new line. Text is escaped on the page, so player names are safe.

function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function settings() {
    const custom = core.getSetting("notifications") || {};
    return {
        position: POSITIONS.includes(custom.position) ? custom.position : "top-right",
        sounds: custom.sounds === true,
        duration: Number.isFinite(custom.duration) ? custom.duration : 4500,
        max: Number.isInteger(custom.max) ? custom.max : 5,
    };
}

function payload(text, options = {}) {
    const out = { message: String(text ?? "").slice(0, MAX_TEXT), type: TYPES.includes(options.type) ? options.type : "info" };
    if (options.title !== undefined) out.title = String(options.title).slice(0, MAX_TITLE);
    if (Number.isFinite(options.duration)) out.duration = Math.max(0, Math.min(MAX_DURATION_MS, options.duration));
    if (options.id !== undefined) out.id = String(options.id).replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 64);
    return out;
}

function send(player, text, options) {
    const data = payload(text, options);
    player.emit(`${RES}:notify`, JSON.stringify(data));
    return data.id || null;
}

function configure(player, config = {}) {
    const out = {};
    if (POSITIONS.includes(config.position)) out.position = config.position;
    if (typeof config.sounds === "boolean") out.sounds = config.sounds;
    if (Number.isFinite(config.volume)) out.volume = Math.max(0, Math.min(1, config.volume));
    if (Number.isFinite(config.duration)) out.duration = Math.max(500, Math.min(MAX_DURATION_MS, config.duration));
    if (Number.isInteger(config.max)) out.max = Math.max(1, Math.min(10, config.max));
    player.emit(`${RES}:config`, JSON.stringify(out));
}

const shortcut = (type) => (player, text, options = {}) => send(player, text, { ...options, type });

const api = {
    send,
    info: shortcut("info"),
    success: shortcut("success"),
    warning: shortcut("warning"),
    error: shortcut("error"),
    money: shortcut("money"),
    all(text, options) {
        for (const player of onlinePlayers()) send(player, text, options);
    },
    near(position, radius, text, options) {
        for (const player of onlinePlayers()) {
            const p = player.position;
            if (Math.hypot(p.x - position.x, p.y - position.y, p.z - position.z) <= radius) send(player, text, options);
        }
    },
    hide(player, id) {
        player.emit(`${RES}:hide`, JSON.stringify({ id: String(id) }));
    },
    clear(player) {
        player.emit(`${RES}:clear`, "{}");
    },
    config: configure,
    types: TYPES.slice(),
    positions: POSITIONS.slice(),
};

Exports.register("notify", api);

function demo(player, position) {
    if (position) configure(player, { position });
    const steps = [
        () => api.info(player, "Welcome to Empire Bay. Hold ~y~Left Alt~s~ to look around, ~y~M~s~ for your menu."),
        () => api.success(player, "Tank's full.", { title: "Gas station" }),
        () => api.money(player, "You collected ~g~$25.00~s~ from Freddy's Bar."),
        () => api.warning(player, "Somebody is leaning on ~h~Freddy's Bar~s~.", { title: "Word on the street" }),
        () => api.error(player, "The clerk asks for your ~r~pistol permit~s~.", { title: "Gun shop" }),
        () => api.info(player, "Same notice three times..."),
        () => api.info(player, "Same notice three times..."),
        () => api.info(player, "Same notice three times..."),
        () => api.send(player, "A sticky one. Gone in 3 seconds.", { id: "demo-sticky", duration: 0, title: "Sticky" }),
        () => api.hide(player, "demo-sticky"),
    ];
    const delays = [0, 700, 1400, 2100, 2800, 3500, 3800, 4100, 4800, 7800];
    steps.forEach((step, i) => setTimeout(() => {
        try {
            step();
        } catch (err) {
            // player left
        }
    }, delays[i]));
}

Events.on("inv-core:sessionReady", (player) => configure(player, settings()));

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    core.ready()
        .then(() => {
            core.setNotifier(RES, (player, text, options) => send(player, text, { type: options.type || "info", title: options.title, duration: options.duration }));
            for (const player of onlinePlayers()) if (core.getSession(player)) configure(player, settings());
            core.registerCommand(RES, "notifydemo", {
                permission: "staff.see",
                help: `Show every kind of notification. Optional position: ${POSITIONS.join(", ")}`,
                args: [{ name: "position", type: "string", optional: true, choices: POSITIONS }],
                handler(player, { position }) {
                    demo(player, position);
                },
            });
            core.log(RES, `ready: notifications at ${settings().position}`);
        })
        .catch((err) => core.log(RES, `startup failed: ${err.stack || err.message}`, "error"));
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) core.setNotifier(RES, null);
});
