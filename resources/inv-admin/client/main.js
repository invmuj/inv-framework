// Staff tool client: only does what the server asks, for staff commands the server already authorised.

const GROUND_FROM_Z = 1000;
const GROUND_TO_Z = -200;

Events.on("inv-admin:freeze", (data) => {
    Controls.setEnabled(!data.frozen);
});

Events.on("inv-admin:groundAt", (data) => {
    let z = null;
    try {
        const hit = World.raycast({ x: data.x, y: data.y, z: GROUND_FROM_Z }, { x: data.x, y: data.y, z: GROUND_TO_Z });
        z = hit ? hit.position.z : null;
    } catch (err) {
        z = null;
    }
    Events.emitServer("inv-core:reply", { token: data.token, data: { z } });
});
