// Menu client: shows the menus the server sends and reports which row was picked. It never sends a row's content back.

const RES = "inv-menu";

let viewId = -1;
let ready = false;
const queued = [];
let openCount = 0;
const wantsChange = new Set();
const REPEAT_DELAY_MS = 350;
const REPEAT_EVERY_MS = 90;

// The page never takes focus, so the player keeps walking and looking around (esx_menu_default style).
// Mafia II walks with the arrow keys too, so the menu uses the numpad (and Page Up / Page Down, Enter,
// Backspace for keyboards without one). Names are tried in order: the first the engine knows wins.
const NAV_KEYS = [
    { names: ["numpad8", "num8"], control: "TOP", repeat: true },
    { names: ["numpad2", "num2"], control: "DOWN", repeat: true },
    { names: ["numpad4", "num4"], control: "LEFT", repeat: true },
    { names: ["numpad6", "num6"], control: "RIGHT", repeat: true },
    { names: ["numpad5", "num5"], control: "ENTER" },
    { names: ["pageup"], control: "TOP", repeat: true },
    { names: ["pagedown"], control: "DOWN", repeat: true },
    { names: ["enter", "return"], control: "ENTER" },
    { names: ["backspace"], control: "BACKSPACE" },
];

function toPage(message) {
    if (viewId >= 0 && ready) Web.emit(viewId, "inv-menu:message", message);
    else queued.push(message);
}

function ensureView() {
    if (viewId >= 0) return;
    const screen = Web.getScreenSize();
    viewId = Web.createView(`fw://resources/${RES}/ui/index.html`, { width: screen.width, height: screen.height, x: 0, y: 0, zIndex: 30, visible: true, focus: false });
    releaseInput();
    ready = false;
    Web.on(viewId, "ui:ready", () => {
        ready = true;
        releaseInput();
        while (queued.length > 0) Web.emit(viewId, "inv-menu:message", queued.shift());
    });
    for (const event of ["menu_change", "menu_submit"]) {
        Web.on(viewId, event, (payload) => relay(event, payload));
    }
    Web.on(viewId, "dialog_submit", (payload) => {
        if (payload && dialogOpen) Events.emitServer(`${RES}:dialogSubmit`, { namespace: payload.namespace, name: payload.name, value: String(payload.value || "").slice(0, 256) });
    });
    Web.on(viewId, "dialog_cancel", (payload) => {
        if (payload) Events.emitServer(`${RES}:cancel`, { namespace: payload.namespace, name: payload.name });
    });
    Web.on(viewId, "menu_cancel", (payload) => {
        if (payload) Events.emitServer(`${RES}:cancel`, { namespace: payload._namespace, name: payload._name });
    });
}

// The view must never hold the keyboard or mouse, or the camera stops turning.
function releaseInput() {
    if (viewId < 0) return;
    try {
        Web.focusView(viewId, false);
    } catch (err) {
        console.log(`focusView failed: ${err.message}`);
    }
}

function destroyView() {
    if (viewId < 0) return;
    Web.destroyView(viewId);
    viewId = -1;
    ready = false;
    queued.length = 0;
}

function relay(event, payload) {
    if (!payload || !Array.isArray(payload.elements)) return;
    if (event === "menu_change" && !wantsChange.has(`${payload._namespace}/${payload._name}`)) return;
    const index = payload.elements.indexOf(payload.current) >= 0 ? payload.elements.indexOf(payload.current) : payload.elements.findIndex((e) => e && e.selected);
    if (index < 0) return;
    const value = payload.elements[index].value;
    const message = { namespace: payload._namespace, name: payload._name, index };
    if (typeof value === "number" || typeof value === "boolean") message.value = value;
    Events.emitServer(`${RES}:${event === "menu_submit" ? "submit" : "change"}`, message);
}

Events.on(`${RES}:open`, (data) => {
    ensureView();
    openCount = data.openCount;
    if (data.wantsChange) wantsChange.add(`${data.namespace}/${data.name}`);
    else wantsChange.delete(`${data.namespace}/${data.name}`);
    toPage({ action: "openMenu", namespace: data.namespace, name: data.name, data: data.data });
});

// A text box needs the keyboard: the page takes focus while one is open and gives it back after.
let dialogOpen = null;

function setDialogFocus(on) {
    try {
        if (viewId >= 0) Web.focusView(viewId, on);
    } catch (err) {
        // older builds
    }
}

Events.on(`${RES}:dialog`, (data) => {
    ensureView();
    openCount = data.openCount;
    dialogOpen = `${data.namespace}/${data.name}`;
    toPage({ action: "openDialog", namespace: data.namespace, name: data.name, data: data.data });
    setDialogFocus(true);
});

Events.on(`${RES}:dialogError`, (data) => toPage({ action: "dialogError", namespace: data.namespace, name: data.name, text: data.text }));

Events.on(`${RES}:close`, (data) => {
    if (dialogOpen === `${data.namespace}/${data.name}`) {
        dialogOpen = null;
        setDialogFocus(false);
    }
    openCount = data.openCount;
    wantsChange.delete(`${data.namespace}/${data.name}`);
    toPage({ action: "closeMenu", namespace: data.namespace, name: data.name });
    if (openCount === 0) setTimeout(() => (openCount === 0 ? destroyView() : null), 200);
});

Events.on(`${RES}:closeAll`, () => {
    dialogOpen = null;
    openCount = 0;
    wantsChange.clear();
    destroyView();
});

Events.on(`${RES}:config`, (config) => toPage({ action: "setConfig", config }));

function holdRepeat(name, control) {
    setTimeout(function again() {
        if (openCount === 0 || !Key.isDown(name)) return;
        toPage({ action: "controlPressed", control });
        setTimeout(again, REPEAT_EVERY_MS);
    }, REPEAT_DELAY_MS);
}

const bound = [];

function bindNavigation() {
    for (const key of NAV_KEYS) {
        const name = key.names.find((candidate) => {
            try {
                Key.bind(candidate, "down", () => {
                    if (openCount === 0) return;
                    toPage({ action: "controlPressed", control: key.control });
                    if (key.repeat) holdRepeat(candidate, key.control);
                });
                return true;
            } catch (err) {
                return false;
            }
        });
        if (name) bound.push(name);
        else console.log(`no key name for ${key.control} (tried ${key.names.join(", ")})`);
    }
}

bindNavigation();
console.log(`menu keys: ${bound.join(", ")}`);

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) destroyView();
});
