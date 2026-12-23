// This entry is lazy, including the upstream design system and UI SDK.
// The server has already reduced each data declaration to an opaque slot.
export { mount } from "./upstream/web/src/mount.ts";
const sheet = document.createElement("style");
sheet.textContent = IUI_STYLES;
document.head.append(sheet);
