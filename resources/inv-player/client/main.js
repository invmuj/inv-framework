// Personal menu key, stop key, and keeping the keyboard usable while an animation plays.
// Everything that matters happens on the server.
const MENU_KEY = "M";
const STOP_KEY = "X";
// Moving cancels an animation, like FiveM emotes. Names are tried in order.
const MOVE_KEYS = [["w"], ["a"], ["s"], ["d"], ["space"]];
const RELEASE_AFTER_MS = 150;

let animating = false;

Key.bind(MENU_KEY, "down", () => Events.emitServer("inv-player:menu", {}));
Key.bind(STOP_KEY, "down", () => Events.emitServer("inv-player:stopAnim", {}));

for (const names of MOVE_KEYS) {
    const name = names.find((candidate) => {
        try {
            Key.bind(candidate, "down", () => {
                if (animating) Events.emitServer("inv-player:stopAnim", { moved: true });
            });
            return true;
        } catch (err) {
            return false;
        }
    });
    if (!name) console.log(`no key name for ${names.join("/")}`);
}

// M2O locks the controls while an animation holds the body, and with them every key binding: the
// menu, X and M would all stop answering. Give the controls back right after the animation starts.
Events.on("inv-player:animStarted", () => {
    animating = true;
    setTimeout(() => {
        try {
            const before = Controls.isEnabled();
            Controls.setEnabled(true);
            if (!before) console.log("animation had locked the controls; released them");
        } catch (err) {
            console.log(`releasing controls failed: ${err.message}`);
        }
    }, RELEASE_AFTER_MS);
});

Events.on("inv-player:animStopped", () => {
    animating = false;
    try {
        Controls.setEnabled(true);
    } catch (err) {
        // nothing to release
    }
});

// The server asks where the ground is under a spot (after putting the player back where they left,
// or /unstuck). Looks down from well above, so a player who fell under the map finds the surface above.
Events.on("inv-player:groundAt", (data) => {
    let z = null;
    const from = Number.isFinite(data.from) ? data.from : data.z + 100;
    const range = Number.isFinite(data.range) ? data.range : 400;
    try {
        z = World.getGroundZ(data.x, data.y, from, range);
    } catch (err) {
        z = null;
    }
    Events.emitServer("inv-core:reply", { token: data.token, data: { z: Number.isFinite(z) ? z : null } });
});

// Falling through the map (after a teleport, a respawn, a bad spot): the body drops without end. Every
// second this game looks at how far it fell; a drop of more than 18 m tells the server, with the last spot
// where it stood still. Tunnels and basements are left alone: standing under a street is not falling.
const FALL_CHECK_MS = 1000;
const FALL_DROP_M = 18;
const STEADY_M = 1.5;
const FALL_REPORT_MS = 5000;
const LOWEST_Z = -250; // nothing in the city is this far down
const HIGHEST_Z = 200; // nor this high up
let lastZ = null;
let lastXY = null;
let dropping = 0; // seconds in a row the body dropped fast
let lastGround = null; // the last spot where the body stood still on something
let reportedAt = 0;
const TELEPORT_M = 30;
setInterval(() => {
    try {
        if (!LocalPlayer || LocalPlayer.getVehicle() || (typeof Noclip !== "undefined" && Noclip.enabled)) {
            lastZ = null;
            lastXY = null;
            dropping = 0;
            return;
        }
        const p = LocalPlayer.position;
        // Put somewhere else (joining, /tpm, a respawn): start over from here.
        if (lastXY && Math.hypot(p.x - lastXY.x, p.y - lastXY.y) > TELEPORT_M) {
            lastZ = null;
            dropping = 0;
            lastGround = null;
        }
        lastXY = { x: p.x, y: p.y };
        if (lastZ !== null && Math.abs(lastZ - p.z) < STEADY_M && p.z > LOWEST_Z && p.z < HIGHEST_Z) lastGround = { x: p.x, y: p.y, z: p.z };
        dropping = lastZ !== null && lastZ - p.z > FALL_DROP_M ? dropping + 1 : 0;
        // Falling through the map keeps dropping: two fast seconds in a row, not one jump down.
        if (dropping >= 2 && Date.now() - reportedAt > FALL_REPORT_MS) {
            reportedAt = Date.now();
            Events.emitServer("inv-player:falling", lastGround ? { x: lastGround.x, y: lastGround.y, z: lastGround.z } : {});
        }
        lastZ = p.z;
    } catch (err) {
        lastZ = null;
    }
}, FALL_CHECK_MS);

// Held still high above a spot while the city there loads (the server is putting the body back on top).
let heldNoclip = null;
Events.on("inv-player:hold", (data) => {
    try {
        if (data && data.on) {
            if (heldNoclip === null) heldNoclip = { enabled: Noclip.enabled, speed: Noclip.speed, boost: Noclip.boostMultiplier };
            Noclip.speed = 0;
            Noclip.boostMultiplier = 0;
            Noclip.enabled = true;
        } else if (heldNoclip !== null) {
            Noclip.enabled = heldNoclip.enabled;
            Noclip.speed = heldNoclip.speed;
            Noclip.boostMultiplier = heldNoclip.boost;
            heldNoclip = null;
            lastZ = null;
        }
    } catch (err) {
        // no noclip: the server keeps putting the body back up
    }
});
