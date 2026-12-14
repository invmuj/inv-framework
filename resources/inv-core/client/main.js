// INV core client: shows what the server says. Nothing here decides anything.

Events.on("inv-core:notify", (data) => {
    Hud.showMessage(String(data.text), Number(data.seconds) || 4);
});

// --- Third eye (hold Left Alt) ---------------------------------------------------------------------
// Reports what the crosshair is on; the server answers with the options this player may use there.
// Left click turns on the cursor to pick one. Release Alt, Esc or right click closes it.

const TARGET_KEYS = ["lalt", "alt"];
const CLICK_KEY = "mouse1";
const AIM_EVERY_MS = 120;
const AIM_RANGE_M = 8;

const eye = { held: false, viewId: -1, ready: false, locked: false, seq: 0, options: [], lastKey: "", savedStyle: null, timer: null, altName: null };

function eyeToPage(message) {
    if (eye.viewId >= 0 && eye.ready) Web.emit(eye.viewId, "inv-core:target", message);
}

function eyeView() {
    if (eye.viewId >= 0) return;
    const screen = Web.getScreenSize();
    eye.viewId = Web.createView("fw://resources/inv-core/ui/target.html", { width: screen.width, height: screen.height, x: 0, y: 0, zIndex: 40, visible: true, focus: false });
    eye.ready = false;
    try {
        Web.focusView(eye.viewId, false);
    } catch (err) {
        // older builds
    }
    Web.on(eye.viewId, "target:ready", () => {
        eye.ready = true;
        eyeToPage({ action: "show", options: eye.options });
    });
    Web.on(eye.viewId, "target:select", (data) => {
        if (data && Number.isInteger(data.index)) Events.emitServer("inv-core:targetSelect", { seq: eye.seq, index: data.index });
        closeEye();
    });
    Web.on(eye.viewId, "target:close", () => closeEye());
}

function blockFighting(on) {
    try {
        if (typeof Controls.setStyle !== "function" || !Controls.Style) return;
        if (on) {
            eye.savedStyle = Controls.getStyle();
            const s = Controls.Style;
            Controls.setStyle(eye.savedStyle & ~(s.Fire | s.CloseCombat | s.Zoom));
        } else if (eye.savedStyle !== null) {
            Controls.setStyle(eye.savedStyle);
            eye.savedStyle = null;
        }
    } catch (err) {
        // the eye still works, punching just isn't blocked
    }
}

function aimKey(hit) {
    if (!hit) return "none";
    if (hit.networkId !== null && hit.networkId !== undefined) return `${hit.type}:${hit.networkId}`;
    const p = hit.position;
    return `pos:${Math.round(p.x * 2)}:${Math.round(p.y * 2)}:${Math.round(p.z * 2)}`;
}

function aim() {
    if (!eye.held || eye.locked) return;
    let hit = null;
    try {
        const screen = Web.getScreenSize();
        hit = Camera.raycastFromScreen(screen.width / 2, screen.height / 2, AIM_RANGE_M, { ignoreLocalPlayer: true });
    } catch (err) {
        hit = null;
    }
    const key = aimKey(hit);
    if (key !== eye.lastKey) {
        eye.lastKey = key;
        const message = { type: hit ? hit.type : "none" };
        if (hit && hit.networkId !== null && hit.networkId !== undefined) message.networkId = hit.networkId;
        if (hit && hit.position) message.position = { x: hit.position.x, y: hit.position.y, z: hit.position.z };
        Events.emitServer("inv-core:targetAim", message);
    }
    eye.timer = setTimeout(aim, AIM_EVERY_MS);
}

function openEye() {
    if (eye.held) return;
    eye.held = true;
    eye.locked = false;
    eye.lastKey = "";
    eye.options = [];
    blockFighting(true);
    eyeView();
    eyeToPage({ action: "show", options: [] });
    aim();
}

function closeEye() {
    if (!eye.held && eye.viewId < 0) return;
    eye.held = false;
    eye.locked = false;
    clearTimeout(eye.timer);
    blockFighting(false);
    if (eye.viewId >= 0) {
        Web.destroyView(eye.viewId);
        eye.viewId = -1;
        eye.ready = false;
    }
}

// Left click with options showing: hand the mouse to the page so an option can be clicked.
function lockEye() {
    if (!eye.held || eye.locked || eye.options.length === 0) return;
    eye.locked = true;
    clearTimeout(eye.timer);
    try {
        Web.focusView(eye.viewId, true);
    } catch (err) {
        // older builds
    }
    eyeToPage({ action: "lock" });
}

Events.on("inv-core:targetOptions", (data) => {
    if (!eye.held || eye.locked) return;
    eye.seq = data.seq;
    eye.options = data.options || [];
    eyeToPage({ action: "show", title: data.title || "", options: eye.options });
});

function bindEye() {
    eye.altName = TARGET_KEYS.find((name) => {
        try {
            Key.bind(name, "down", openEye);
            Key.bind(name, "up", () => {
                if (!eye.locked) closeEye();
            });
            return true;
        } catch (err) {
            return false;
        }
    });
    if (!eye.altName) console.log(`third eye: no key name accepted (tried ${TARGET_KEYS.join(", ")})`);
    try {
        Key.bind(CLICK_KEY, "down", lockEye);
    } catch (err) {
        console.log(`third eye: '${CLICK_KEY}' not accepted`);
    }
}

bindEye();

Events.on("resourceStop", (resourceName) => {
    if (resourceName === "inv-core") closeEye();
});

// --- /boxes: wireframes of hitboxes and third-eye spots (staff) -----------------------------------
// The server sends the boxes near this player once a second; every frame their corners are projected
// through the camera and the edges drawn on a see-through page that never takes the mouse.

const DRAW_EVERY_MS = 33;
const EDGES = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
const debug = { boxes: [], viewId: -1, ready: false, timer: null };

function corners(box) {
    const cos = Math.cos(box.heading);
    const sin = Math.sin(box.heading);
    const out = [];
    for (const sz of [-1, 1]) {
        for (const sy of [-1, 1]) {
            for (const sx of [-1, 1]) {
                const lx = sx * box.half.x;
                const ly = sy * box.half.y;
                out.push({ x: box.center.x + lx * cos - ly * sin, y: box.center.y + lx * sin + ly * cos, z: box.center.z + sz * box.half.z });
            }
        }
    }
    return out;
}

function project(p) {
    try {
        const s = Camera.worldToScreen(p.x, p.y, p.z);
        return s && s.visible ? s : null;
    } catch (err) {
        return null;
    }
}

function drawBoxes() {
    if (debug.viewId < 0 || !debug.ready) return;
    const lines = [];
    const labels = [];
    for (const box of debug.boxes) {
        const pts = corners(box).map(project);
        for (const [a, b] of EDGES) if (pts[a] && pts[b]) lines.push([pts[a].x, pts[a].y, pts[b].x, pts[b].y, box.color]);
        const top = project({ x: box.center.x, y: box.center.y, z: box.center.z + box.half.z + 0.3 });
        if (top) labels.push([top.x, top.y, box.label, box.color]);
    }
    Web.emit(debug.viewId, "inv-core:debug", { lines, labels });
}

function stopDebug() {
    clearInterval(debug.timer);
    debug.timer = null;
    debug.boxes = [];
    if (debug.viewId >= 0) {
        Web.destroyView(debug.viewId);
        debug.viewId = -1;
        debug.ready = false;
    }
}

Events.on("inv-core:debugBoxes", (data) => {
    if (!data || !data.on) return stopDebug();
    debug.boxes = data.boxes || [];
    if (debug.viewId < 0) {
        const screen = Web.getScreenSize();
        debug.viewId = Web.createView("fw://resources/inv-core/ui/debug.html", { width: screen.width, height: screen.height, x: 0, y: 0, zIndex: 20, visible: true, focus: false });
        try {
            Web.focusView(debug.viewId, false);
        } catch (err) {
            // older builds
        }
        Web.on(debug.viewId, "debug:ready", () => {
            debug.ready = true;
        });
    }
    if (!debug.timer) debug.timer = setInterval(drawBoxes, DRAW_EVERY_MS);
});

Events.on("resourceStop", (resourceName) => {
    if (resourceName === "inv-core") stopDebug();
});
