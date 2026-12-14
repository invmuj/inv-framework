// Stops a native shop menu from opening when the server says this player is barred from that shop
// (no permit, and so on). The server checks again on every purchase, so this is only for comfort.
let barred = {};

Events.on("inv-shops:access", (data) => {
    barred = (data && data.barred) || {};
});

Events.on("shopOpen", (shop) => {
    const reason = barred[shop.shopName] || barred[shop.shopPath];
    if (!reason) return;
    try {
        Hud.showMessage(String(reason), 5);
    } catch (err) {
        // no HUD message, still barred
    }
    Events.emitServer("inv-shops:refused", { shop: String(shop.shopName || shop.shopPath || "").slice(0, 96) });
    return false;
});
