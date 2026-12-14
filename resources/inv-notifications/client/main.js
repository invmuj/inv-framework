// Shows the notifications the server sends on a see-through page that never takes the mouse.
const RES = "inv-notifications";

let viewId = -1;
let ready = false;
const queued = [];

function toPage(message) {
    if (viewId >= 0 && ready) Web.emit(viewId, `${RES}:message`, message);
    else queued.push(message);
    ensureView();
}

function ensureView() {
    if (viewId >= 0) return;
    const screen = Web.getScreenSize();
    viewId = Web.createView(`fw://resources/${RES}/ui/index.html`, { width: screen.width, height: screen.height, x: 0, y: 0, zIndex: 35, visible: true, focus: false });
    try {
        Web.focusView(viewId, false);
    } catch (err) {
        // older builds
    }
    Web.on(viewId, "ui:ready", () => {
        ready = true;
        while (queued.length) Web.emit(viewId, `${RES}:message`, queued.shift());
    });
}

Events.on(`${RES}:notify`, (data) => toPage({ action: "notify", ...data }));
Events.on(`${RES}:hide`, (data) => toPage({ action: "hide", id: data.id }));
Events.on(`${RES}:clear`, () => toPage({ action: "clear" }));
Events.on(`${RES}:config`, (data) => toPage({ action: "config", config: data }));

Events.on("resourceStop", (resourceName) => {
    if (resourceName === RES && viewId >= 0) Web.destroyView(viewId);
});
