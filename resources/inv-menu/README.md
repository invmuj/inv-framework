# inv-menu

INV's `esx_menu_default`: the 1951 Empire Bay menu (gold-bordered card, typewriter rows, paper-strip selection, typewriter sounds). The page comes is the INV menu mockup (`ui/menu.js`, `ui/style.css`); `ui/index.html` adds the M2O bridge.

## Server-owned menus

Menus are opened from the **server**. The server keeps its own copy of every row; the client only answers "row N, value V", checked against that copy before your handler runs. Handlers get the server's element, so a row's `value` can be an object (a price, an item id) that never leaves the server.

```js
const menu = Exports.get("inv-menu", "menu");

menu.open("inv-shops", player, "shop", "harrys", {
    title: "Harry's",
    subtitle: "Hunters Point",
    align: "top-left",
    elements: [
        { label: "Pistols", type: "separator" },
        { label: "Colt 1911", value: { weaponId: 4, cents: 4500 }, rightLabel: "$45.00" },
        { label: "Rounds", type: "slider", min: 0, max: 50, step: 10 },
        { label: "Gift wrap", type: "checkbox" },
    ],
}, {
    onSubmit(player, element, handle) { /* element is the server copy */ },
    onChange(player, element, handle) { /* optional; only then does the client send changes */ },
    onCancel(player, _, handle) { /* optional; default closes the menu */ },
});
```

| API | |
|---|---|
| `open(resource, player, namespace, name, data, handlers)` | returns a handle: `close()`, `update(data)`, `isOpen()`, `data` |
| `close(player, namespace, name)`, `closeAll(player)`, `isOpen(player, namespace, name)` | |
| `dialog(resource, player, namespace, name, { title, label, value, placeholder, maxLength, numeric }, { onSubmit(player, text, handle), onCancel })` | A text box (`esx_menu_dialog`). It takes the keyboard while open; Enter confirms, Esc goes back. `handle.error("...")` refuses the value and keeps it open; `handle.close()` |
| `escape(text)` | **Always** escape player-written text (names, notes): labels are HTML |
| `setConfig(player, { sounds, volume, visibleRows, kicker })` | |

Element and menu fields are the `esx_menu_default` ones: `label`, `value`, `type` (`slider`, `checkbox`, `separator`), `options`, `min`/`max`/`step`/`format`, `rightLabel`, `submenu`, `description`, `disabled`, `selected`; menu `title`, `subtitle`, `align`, `visibleRows`, `description`.

Only the top menu takes picks. Menus close when their resource stops. Staff can try `/menudemo`.

## Keys

The menu never takes the keyboard or mouse: you keep walking and turning the camera. Mafia II walks with the arrow keys as well, so the menu uses **Numpad 8 / 2** (up, down), **Numpad 4 / 6** (sliders), **Numpad 5** or **Enter** (pick) and **Backspace** (back). **Page Up / Page Down** also move up and down on keyboards without a numpad. Keys are in `client/main.js`; the client log prints `menu keys: ...` with the ones the game accepted.

Typewriter sounds are off by default; `setConfig(player, { sounds: true })` turns them on for a player.

## Fonts

Put `Limelight-Regular.ttf` and `SpecialElite-Regular.ttf` (Google Fonts, OFL) in `ui/fonts/`. Without them it falls back to Bodoni/Georgia and Courier.
