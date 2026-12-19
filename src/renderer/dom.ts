/** Tiny DOM helpers and the typed bridge to the main process. */

import type {AppAction, InvokeChannel} from "../shared/ipc.js";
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

export {formatSize as formatBytes} from "../shared/format.js";

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** List date: time today, "Yesterday", weekday within a week, else "12 Dec" / "12 Dec 2025". */
export const listDate = (ms: number, actual: boolean): string => {
    if (!ms) return "";
    const d = new Date(ms);
    const now = new Date();
    if (sameDay(d, now)) return d.toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit"});
    if (!actual) {
        const y = new Date(now);
        y.setDate(now.getDate() - 1);
        if (sameDay(d, y)) return "Yesterday";
        if (now.getTime() - d.getTime() < 6 * 86400_000) return d.toLocaleDateString("en-GB", {weekday: "short"});
    }
    return d.toLocaleDateString("en-GB", d.getFullYear() === now.getFullYear() ? {day: "numeric", month: "short"} : {day: "numeric", month: "short", year: "numeric"});
};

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
export const contextMenu = (x: number, y: number, items: Array<{label: string; run: () => void; danger?: boolean; disabled?: boolean} | "sep">): void => {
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
                          role: "menuitem",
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
