/** Tiny DOM helpers and the typed bridge to the main process. */

import type {AppAction, InvokeChannel} from "../shared/ipc.js";
import {COMPOSE_FONTS, type ComposeFont} from "../shared/prefs.js";
import {setIcon, type IconName} from "./icons.js";

interface Bridge {
    invoke: (channel: InvokeChannel, ...args: unknown[]) => Promise<unknown>;
    on: (channel: string, listener: (payload: unknown) => void) => () => void;
}

declare global {
    interface Window {
        cs: Bridge;
    }
}

export const bridge = (): Bridge => window.cs;

export const invoke = <T>(channel: InvokeChannel, ...args: unknown[]): Promise<T> => bridge().invoke(channel, ...args) as Promise<T>;

export const action = (a: AppAction): Promise<void> => invoke<void>("app:action", a);

/** Error text from a failed invoke, without Electron's "Error invoking remote method" prefix. */
export const errorText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & {class?: string; on?: Partial<Record<keyof HTMLElementEventMap, (e: Event) => void>>; icon?: IconName};

export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] => {
    const el = document.createElement(tag);
    if (props) {
        for (const [k, v] of Object.entries(props)) {
            if (v === undefined || v === null || v === false) continue;
            if (k === "class") el.className = String(v);
            else if (k === "on") {
                for (const [ev, fn] of Object.entries(v as Record<string, (e: Event) => void>)) el.addEventListener(ev, fn);
            } else if (k === "icon") {
                el.append(icon(v as IconName));
            } else if (k === "style" && typeof v === "object") {
                for (const [prop, val] of Object.entries(v as Record<string, string>)) el.style.setProperty(prop, val);
            } else if (k in el && typeof v !== "string") {
                (el as unknown as Record<string, unknown>)[k] = v;
            } else {
                el.setAttribute(k, v === true ? "" : String(v));
            }
        }
    }
    for (const c of children) {
        if (c === null || c === undefined || c === false) continue;
        el.append(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
};

export const icon = (name: IconName): Element => {
    const s = document.createElement("span");
    setIcon(s, name);
    return s.firstElementChild ?? s;
};

export const iconButton = (name: IconName, title: string, onClick: (e: Event) => void, extra = ""): HTMLButtonElement =>
    h("button", {class: `icon-btn ${extra}`.trim(), title, "aria-label": title, on: {click: onClick}}, icon(name));

export {formatSize as formatBytes, listDate} from "../shared/format.js";

export const fullDate = (ms: number): string =>
    ms ? new Date(ms).toLocaleString("en-GB", {weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"}) : "";

/** Modal dialog drawn in the page. Resolves with the pressed button's value, or null. */
export const modal = (title: string, body: Node | string, buttons: Array<{label: string; value: string; primary?: boolean; danger?: boolean}>): Promise<string | null> =>
    new Promise((resolve) => {
        const close = (v: string | null) => {
            overlay.remove();
            document.removeEventListener("keydown", onKey, true);
            resolve(v);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close(null);
            }
        };
        const dialog = h(
            "div",
            {class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title},
            h("h2", {class: "modal-title"}, title),
            h("div", {class: "modal-body"}, body),
            h(
                "div",
                {class: "modal-actions"},
                ...buttons.map((b) => h("button", {class: `btn ${b.primary ? "primary" : ""} ${b.danger ? "danger" : ""}`, on: {click: () => close(b.value)}}, b.label)),
            ),
        );
        const overlay = h("div", {class: "modal-overlay", on: {mousedown: (e) => e.target === overlay && close(null)}}, dialog);
        document.body.append(overlay);
        document.addEventListener("keydown", onKey, true);
        (dialog.querySelector("input, textarea, select") as HTMLElement | null)?.focus() ?? (dialog.querySelector(".btn.primary") as HTMLElement | null)?.focus();
    });

/** Ask for a line of text. */
export const promptText = async (title: string, label: string, value: string, placeholder = ""): Promise<string | null> => {
    const input = h("input", {class: "text-input wide", value, placeholder, "aria-label": label}) as HTMLInputElement;
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") (input.closest(".modal")?.querySelector(".btn.primary") as HTMLElement | null)?.click();
    });
    const r = await modal(title, h("label", {class: "field"}, h("span", null, label), input), [
        {label: "Cancel", value: "cancel"},
        {label: "Save", value: "ok", primary: true},
    ]);
    return r === "ok" ? input.value : null;
};

/** Context menu at the pointer. */
export const contextMenu = (x: number, y: number, items: Array<{label: string; run: () => void; danger?: boolean; disabled?: boolean; checked?: boolean} | "sep">): void => {
    document.querySelector(".ctx-menu")?.remove();
    const menu = h(
        "div",
        {class: "ctx-menu", role: "menu"},
        ...items.map((it) =>
            it === "sep"
                ? h("div", {class: "ctx-sep", role: "separator"})
                : h(
                      "button",
                      {
                          class: `ctx-item ${it.danger ? "danger" : ""}`,
                          role: it.checked === undefined ? "menuitem" : "menuitemradio",
                          "aria-checked": it.checked === undefined ? undefined : String(it.checked),
                          disabled: !!it.disabled,
                          on: {
                              click: () => {
                                  menu.remove();
                                  it.run();
                              },
                          },
                      },
                      it.label,
                  ),
        ),
    );
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
    const away = (e: Event) => {
        if (!menu.contains(e.target as Node)) {
            menu.remove();
            document.removeEventListener("mousedown", away, true);
            document.removeEventListener("keydown", esc, true);
        }
    };
    const esc = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
            menu.remove();
            document.removeEventListener("mousedown", away, true);
            document.removeEventListener("keydown", esc, true);
        }
    };
    setTimeout(() => {
        document.addEventListener("mousedown", away, true);
        document.addEventListener("keydown", esc, true);
    });
    (menu.querySelector(".ctx-item:not([disabled])") as HTMLElement | null)?.focus();
};

/** Apply a theme pushed by the main process to this page. */
export const applyThemeVars = (t: {vars: Record<string, string>; mode: string; reduceMotion: boolean; density?: string; selectionStyle?: string; unreadStyle?: string; readStyle?: string}): void => {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
    root.dataset["mode"] = t.mode;
    root.dataset["reduceMotion"] = String(t.reduceMotion);
    if (t.density) root.dataset["density"] = t.density;
    if (t.selectionStyle) root.dataset["selection"] = t.selectionStyle;
    if (t.unreadStyle) root.dataset["unread"] = t.unreadStyle;
    if (t.readStyle) root.dataset["read"] = t.readStyle;
};

/** What the hint under a hovered link says: where it really goes, and what a click does. Exported for tests. */
export const linkHint = (url: string): {where: string; how: string} => {
    if (/^mailto:/i.test(url)) {
        let to = url.slice(7).split("?")[0] ?? "";
        try {
            to = decodeURIComponent(to);
        } catch {
            /* leave as is */
        }
        return {where: to, how: to ? `Click to write to ${to}` : "Click to write a message"};
    }
    return {where: url, how: "Click to open in your browser"};
};

/**
 * A small bar at the bottom of `area` (the reading column, or the whole message window) while the mouse
 * is over a link. The real address shows there, which also helps to spot links that pretend to go elsewhere.
 */
export const showLinkHints = (area: () => HTMLElement | null): void => {
    const el = h("div", {class: "link-hint", role: "status", hidden: true});
    document.body.append(el);
    // Message bodies are frames of their own: a move over this page means the mouse left them.
    document.addEventListener("pointermove", () => (el.hidden = true), {passive: true});
    bridge().on("link:hover", (p) => {
        const url = typeof p === "string" ? p : "";
        const box = area()?.getBoundingClientRect();
        el.hidden = !url || !box || !box.width;
        if (el.hidden || !box) return;
        const {where, how} = linkHint(url);
        el.replaceChildren(h("span", {class: "lh-where"}, where), h("span", {class: "lh-how"}, how));
        el.style.left = `${box.left + 8}px`;
        el.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
    });
};

/** Whether the computer has this font: text measured in it differs from the browser's fallbacks. */
const installedFont = (family: string): boolean => {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return false;
    const sample = "mmmmmmmmmmlli WW@#1 Яжфы ßéñ";
    return ["monospace", "serif", "sans-serif"].some((base) => {
        ctx.font = `72px ${base}`;
        const plain = ctx.measureText(sample).width;
        ctx.font = `72px "${family}", ${base}`;
        return ctx.measureText(sample).width !== plain;
    });
};

/** Fonts to offer when writing: the ones Central Station brings, then those installed here (Aptos only if installed normally). */
export const availableFonts = (): ComposeFont[] => COMPOSE_FONTS.filter((f) => f.bundled || installedFont(f.label));

export const fontLabel = (f: ComposeFont): string => (f.noCyrillic ? `${f.label} (no Russian letters)` : f.label);
