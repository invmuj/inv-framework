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
    try {
        z = World.getGroundZ(data.x, data.y, data.z + 100, 400);
    } catch (err) {
        z = null;
    }
    Events.emitServer("inv-core:reply", { token: data.token, data: { z: Number.isFinite(z) ? z : null } });
});
