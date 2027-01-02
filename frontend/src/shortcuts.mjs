import { shallowRef } from "vue";

export const actions = {
  previous: "上一页", next: "下一页", highlight: "高亮", text: "文字批注",
  ink: "手写", eraser: "画笔 / 橡皮擦", undo: "撤销批注", cancel: "取消 / 退出模式",
  saveText: "保存文字批注", send: "发送问答", newline: "问答换行", voice: "按住语音提问",
};

const mac = navigator.platform.startsWith("Mac");
const defaults = {
  region: "Control",
  previous: ["ArrowUp", "ArrowLeft"], next: ["ArrowDown", "ArrowRight"],
  highlight: ["Control+M", mac ? "" : "M"], text: ["Control+N", mac ? "" : "N"],
  ink: ["Control+W", "W"], eraser: ["Control+E", "E"], undo: ["Control+Z"], cancel: ["Escape"],
  saveText: ["Control+Enter"], send: ["Enter"], newline: ["Shift+Enter"], voice: ["V"],
};
const storageKey = "pdf-reader.shortcuts.v1";
export const modifiers = { Control: "Ctrl", Shift: "Shift", Alt: "Alt", Meta: "Meta" };
const names = { ...modifiers, ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc" };

export function label(combo) {
  return combo.split("+").map(part => names[part] ?? part).join("+");
}

export function keyCombo(event) {
  let key = event.key;
  if (key in modifiers || event.isComposing || event.keyCode === 229) return "";
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (key === " ") key = "Space";
  else if (key.length === 1) key = key.toUpperCase();
  if (!key || ["Dead", "Process", "Unidentified", "+", "Tab"].includes(key)) return "";
  return [event.ctrlKey && "Control", event.shiftKey && "Shift", event.altKey && "Alt",
    event.metaKey && "Meta", key].filter(Boolean).join("+");
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const action of ["undo", "voice"]) {
      if (!saved || Object.hasOwn(saved, action)) continue;
      const [combo] = defaults[action];
      const taken = Object.values(saved).some(keys => Array.isArray(keys) && keys.includes(combo));
      saved[action] = [taken ? "" : combo];
    }
    if (saved && Object.hasOwn(modifiers, saved.region) && Object.keys(actions).every(action =>
      Array.isArray(saved[action]) && saved[action].length === defaults[action].length &&
      saved[action].every(key => typeof key === "string"))) return saved;
  } catch {
    // Storage may be unavailable in private browsing.
  }
  return defaults;
}

export const shortcuts = shallowRef(load());

export function shortcutDraft() {
  return structuredClone(shortcuts.value);
}

export function resetShortcuts() {
  return structuredClone(defaults);
}

export function saveShortcuts(draft) {
  const value = JSON.stringify(draft);
  if (value === JSON.stringify(shortcuts.value)) return true;
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    return false;
  }
  shortcuts.value = JSON.parse(value);
  return true;
}

export function matches(action, event) {
  const key = keyCombo(event);
  return Boolean(key && shortcuts.value[action].includes(key));
}

export function shortcutLabel(action) {
  return shortcuts.value[action].filter(Boolean).map(label).join(" 或 ");
}

export function regionHeld(event) {
  return event.getModifierState(shortcuts.value.region);
}
