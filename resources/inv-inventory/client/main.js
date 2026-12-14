// Inventory client: opens the panel and relays button presses. The server decides everything.

const RES = "inv-inventory";
const OPEN_KEY = "I";
const ACTIONS = ["use", "give", "drop", "move"];

let viewId = -1;
let ready = false;
let pending = null;

function closeView(tellServer) {
    if (viewId >= 0) {
        Web.destroyView(viewId);
        viewId = -1;
        ready = false;
    }
    if (tellServer) Events.emitServer(`${RES}:close`, {});
}

function openView() {
    const screen = Web.getScreenSize();
    viewId = Web.createView(`fw://resources/${RES}/ui/index.html`, { width: screen.width, height: screen.height, x: 0, y: 0, zIndex: 20, visible: true, focus: true });
    Web.on(viewId, "ui:ready", () => {
        ready = true;
        if (pending) Web.emit(viewId, "inv:data", pending);
    });
    Web.on(viewId, "ui:close", () => closeView(true));
    Web.on(viewId, "inv:action", (payload) => {
        if (!payload || !ACTIONS.includes(payload.action)) return;
        Events.emitServer(`${RES}:${payload.action}`, payload.args || {});
    });
}

Events.on(`${RES}:show`, (data) => {
    pending = data;
    if (viewId < 0) openView();
    else if (ready) Web.emit(viewId, "inv:data", data);
});

Events.on(`${RES}:hide`, () => closeView(false));

Key.bind(OPEN_KEY, "down", () => {
    if (viewId >= 0) closeView(true);
    else Events.emitServer(`${RES}:open`, {});
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES) closeView(false);
});
