const RES = "inv-menu";
const MAX_ELEMENTS = 200;
const NAME_SCHEMA = { type: "string", maxLength: 64, pattern: /^[A-Za-z0-9_:.-]+$/ };
const SENT_FIELDS = ["label", "value", "type", "options", "min", "max", "step", "format", "rightLabel", "submenu", "arrow", "description", "disabled", "selected", "unselectable"];
const MENU_FIELDS = ["title", "subtitle", "kicker", "align", "visibleRows", "description"];

const core = Exports.get("inv-core", "core");

// Open menus per player. The server keeps its own copy of every element; the client only ever answers with
// "row N, value V", which is checked against that copy.
const open = new Map();

// World.players / World.vehicles are engine collections with .filter() but no iterator: copy them into real arrays.
function onlinePlayers() {
    return World.players ? World.players.filter(() => true) : [];
}

function menusOf(player) {
    let list = open.get(player.id);
    if (!list) {
        list = [];
        open.set(player.id, list);
    }
    return list;
}

function findMenu(player, namespace, name) {
    return menusOf(player).find((m) => m.namespace === namespace && m.name === name) || null;
}

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function isSelectable(e) {
    return e && e.type !== "separator" && !e.disabled && !e.unselectable;
}

function bounds(e) {
    return Array.isArray(e.options) ? { min: 0, max: e.options.length - 1, step: 1 } : { min: e.min ?? 0, max: e.max ?? 100, step: e.step ?? 1 };
}

function normalize(data) {
    if (!data || !Array.isArray(data.elements)) throw new Error("menu data needs an elements array");
    if (data.elements.length > MAX_ELEMENTS) throw new Error(`menu has more than ${MAX_ELEMENTS} elements`);
    const elements = data.elements.map((element) => {
        const e = { ...element };
        if (e.type === "slider" && typeof e.value !== "number") e.value = Array.isArray(e.options) ? 0 : e.min ?? 0;
        if (e.type === "checkbox") e.value = !!e.value;
        return e;
    });
    let selected = elements.findIndex((e) => e.selected && isSelectable(e));
    if (selected === -1) selected = elements.findIndex(isSelectable);
    elements.forEach((e, i) => (e.selected = i === selected));
    return { ...data, elements };
}

function forClient(data) {
    const out = {};
    for (const field of MENU_FIELDS) if (data[field] !== undefined) out[field] = data[field];
    out.elements = data.elements.map((e) => {
        const sent = {};
        for (const field of SENT_FIELDS) {
            if (e[field] === undefined) continue;
            if (field === "value" && e[field] !== null && typeof e[field] === "object") continue;
            sent[field] = e[field];
        }
        return sent;
    });
    return out;
}

function send(player, event, payload) {
    player.emit(`${RES}:${event}`, JSON.stringify({ ...payload, openCount: menusOf(player).length }));
}

function handleFor(player, menu) {
    return {
        namespace: menu.namespace,
        name: menu.name,
        get data() {
            return menu.data;
        },
        isOpen: () => menusOf(player).includes(menu),
        close: () => closeMenu(player, menu.namespace, menu.name),
        update(data) {
            menu.data = normalize(data);
            send(player, "open", { namespace: menu.namespace, name: menu.name, data: forClient(menu.data), wantsChange: !!menu.handlers.onChange });
        },
    };
}

function openMenu(resource, player, namespace, name, data, handlers = {}) {
    for (const [label, value] of [["namespace", namespace], ["name", name]]) {
        if (core.validate(NAME_SCHEMA, value)) throw new Error(`menu ${label} '${value}' must be 1-64 of A-Z a-z 0-9 _ : . -`);
    }
    const list = menusOf(player);
    const existing = list.findIndex((m) => m.namespace === namespace && m.name === name);
    if (existing >= 0) list.splice(existing, 1);
    const menu = { resource, namespace, name, data: normalize(data), handlers };
    menu.handle = handleFor(player, menu);
    list.push(menu);
    send(player, "open", { namespace, name, data: forClient(menu.data), wantsChange: !!handlers.onChange });
    return menu.handle;
}

// A text box, like esx_menu_dialog: one line of input with a title and a label. The page takes the
// keyboard while it is open. numeric: only numbers are accepted. The handler may refuse the value with
// handle.error("...") and keep the box open.
function openDialog(resource, player, namespace, name, data = {}, handlers = {}) {
    for (const [label, value] of [["namespace", namespace], ["name", name]]) {
        if (core.validate(NAME_SCHEMA, value)) throw new Error(`dialog ${label} '${value}' must be 1-64 of A-Z a-z 0-9 _ : . -`);
    }
    const list = menusOf(player);
    const existing = list.findIndex((m) => m.namespace === namespace && m.name === name);
    if (existing >= 0) list.splice(existing, 1);
    const clean = {
        title: String(data.title || ""),
        label: String(data.label || ""),
        value: data.value === undefined ? "" : String(data.value),
        placeholder: String(data.placeholder || ""),
        maxLength: Math.max(1, Math.min(200, Number(data.maxLength) || 64)),
        numeric: !!data.numeric,
    };
    const dialog = { resource, namespace, name, dialog: true, data: clean, handlers };
    dialog.handle = {
        namespace,
        name,
        isOpen: () => menusOf(player).includes(dialog),
        close: () => closeMenu(player, namespace, name),
        error: (text) => send(player, "dialogError", { namespace, name, text: String(text) }),
    };
    list.push(dialog);
    send(player, "dialog", { namespace, name, data: clean });
    return dialog.handle;
}

function closeMenu(player, namespace, name) {
    const list = menusOf(player);
    const index = list.findIndex((m) => m.namespace === namespace && m.name === name);
    if (index < 0) return false;
    list.splice(index, 1);
    send(player, "close", { namespace, name });
    return true;
}

function closeAll(player) {
    open.delete(player.id);
    player.emit(`${RES}:closeAll`, "{}");
}

// Checks a pick against the server's copy and applies the value. Returns the element, or null when the pick is not valid.
function applyPick(player, { namespace, name, index, value }) {
    const list = menusOf(player);
    const menu = list[list.length - 1];
    if (!menu || menu.dialog || menu.namespace !== namespace || menu.name !== name) return null;
    const element = menu.data.elements[index];
    if (!isSelectable(element)) return null;
    if (element.type === "slider") {
        const { min, max, step } = bounds(element);
        if (typeof value !== "number" || value < min || value > max) return null;
        if (Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-6) return null;
        element.value = value;
    } else if (element.type === "checkbox") {
        if (typeof value !== "boolean") return null;
        element.value = value;
    }
    menu.data.elements.forEach((e, i) => (e.selected = i === index));
    return { menu, element };
}

function runHandler(menu, kind, player, element) {
    const handler = menu.handlers[kind];
    if (!handler) return false;
    Promise.resolve()
        .then(() => handler(player, element, menu.handle))
        .catch((err) => core.log(menu.resource, `menu ${menu.namespace}/${menu.name} ${kind} failed: ${err.stack || err.message}`, "error"));
    return true;
}

const PICK_SCHEMA = {
    type: "object",
    fields: {
        namespace: NAME_SCHEMA,
        name: NAME_SCHEMA,
        index: { type: "int", min: 0, max: MAX_ELEMENTS - 1 },
        value: { type: "scalar", optional: true },
    },
};

function wireClient() {
    core.onClient(RES, `${RES}:submit`, { rateMs: 150, schema: PICK_SCHEMA }, (player, pick) => {
        const picked = applyPick(player, pick);
        if (!picked) return core.log(RES, `${player.nickname} submitted a row that isn't on their menu`, "warn");
        runHandler(picked.menu, "onSubmit", player, picked.element);
    });

    core.onClient(RES, `${RES}:change`, { rateMs: 20, schema: PICK_SCHEMA }, (player, pick) => {
        const picked = applyPick(player, pick);
        if (picked) runHandler(picked.menu, "onChange", player, picked.element);
    });

    core.onClient(RES, `${RES}:dialogSubmit`, { rateMs: 300, schema: { type: "object", fields: { namespace: NAME_SCHEMA, name: NAME_SCHEMA, value: { type: "string", maxLength: 256 } } } }, (player, { namespace, name, value }) => {
        const list = menusOf(player);
        const dialog = list[list.length - 1];
        if (!dialog || !dialog.dialog || dialog.namespace !== namespace || dialog.name !== name) return;
        const text = value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, dialog.data.maxLength);
        if (dialog.data.numeric && !/^-?\d+(\.\d+)?$/.test(text)) return dialog.handle.error("Numbers only.");
        if (!text) return dialog.handle.error("Write something first.");
        runHandler(dialog, "onSubmit", player, text);
    });

    core.onClient(RES, `${RES}:cancel`, { rateMs: 150, schema: { type: "object", fields: { namespace: NAME_SCHEMA, name: NAME_SCHEMA } } }, (player, { namespace, name }) => {
        const menu = findMenu(player, namespace, name);
        if (!menu) return;
        if (!runHandler(menu, "onCancel", player, null)) closeMenu(player, namespace, name);
    });
}

function registerDemo() {
    core.registerCommand(RES, "menudemo", {
        permission: "staff.see",
        help: "Open a sample menu",
        handler(player) {
            api.open(RES, player, RES, "demo", {
                title: "Freddy's Bar",
                subtitle: "Little Italy",
                align: "top-left",
                description: "Pick something. Nothing here costs real money.",
                elements: [
                    { label: "Drinks", type: "separator" },
                    { label: "Coffee", value: "coffee", rightLabel: "$0.10" },
                    { label: "Whiskey", value: "whiskey", rightLabel: "$0.75", description: "Rye, from upstate." },
                    { label: "How many", type: "slider", min: 1, max: 5, value: 1, format: "%s glass(es)" },
                    { label: "Table", type: "slider", options: ["Bar", "Booth", "Back room"] },
                    { label: "Put it on the tab", type: "checkbox", value: false },
                    { label: "Back room", type: "separator" },
                    { label: "Cards with the regulars", value: "cards", submenu: true },
                    { label: "See Freddy", value: "freddy", disabled: true, description: "Freddy is busy." },
                ],
            }, {
                onSubmit(p, element, menu) {
                    if (element.value === "cards") {
                        api.open(RES, p, RES, "demo-cards", {
                            title: "Poker",
                            elements: [{ label: "Sit down", value: "sit" }, { label: "Just watch", value: "watch" }],
                        }, {
                            onSubmit(p2, e2, m2) {
                                core.notify(p2, e2.value === "sit" ? "You take a seat at the table." : "You lean on the wall and watch.");
                                m2.close();
                            },
                        });
                        return;
                    }
                    if (element.type) return;
                    const amount = menu.data.elements.find((e) => e.label === "How many").value;
                    const table = menu.data.elements.find((e) => e.label === "Table");
                    core.notify(p, `${amount} x ${element.label} at the ${table.options[table.value]}.`);
                    menu.close();
                },
            });
        },
    });
}

const api = {
    open: openMenu,
    dialog: openDialog,
    close: closeMenu,
    closeAll,
    escape: escapeHtml,
    isOpen: (player, namespace, name) => !!findMenu(player, namespace, name),
    setConfig(player, config) {
        player.emit(`${RES}:config`, JSON.stringify(config));
    },
};

Exports.register("menu", api);

Events.on("playerDisconnect", (player) => open.delete(player.id));

Events.on("resourceStart", (resourceName) => {
    if (resourceName !== RES) return;
    wireClient();
    registerDemo();
    core.log(RES, "ready");
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) {
        for (const player of onlinePlayers()) if (open.has(player.id)) closeAll(player);
        open.clear();
        return;
    }
    for (const player of onlinePlayers()) {
        for (const menu of [...menusOf(player)]) if (menu.resource === resourceName) closeMenu(player, menu.namespace, menu.name);
    }
});
