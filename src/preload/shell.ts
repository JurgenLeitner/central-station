/**
 * Preload for the trusted app pages (cstation://app): main, message and compose
 * windows. Message bodies, attachment viewers and web accounts get nothing.
 *
 * Sandboxed preloads cannot import local modules, so the channel allow-lists
 * are duplicated from src/shared/ipc.ts (a unit test keeps them in sync).
 */

import {contextBridge, ipcRenderer, type IpcRendererEvent} from "electron";

const INVOKE = new Set([
    "prefs:get",
    "prefs:set",
    "app:info",
    "app:action",
    "app:licence",
    "app:open-link",
    "storage:report",
    "storage:clear",
    "shortcuts:status",
    "shortcuts:set",
    "badge:set",
    "accounts:list",
    "accounts:presets",
    "accounts:add-gmail",
    "accounts:test-imap",
    "accounts:add-imap",
    "accounts:add-web",
    "accounts:update",
    "accounts:remove",
    "accounts:reorder",
    "accounts:relogin",
    "google:get-client",
    "google:set-client",
    "mail:counts",
    "mail:list",
    "mail:open",
    "mail:mark",
    "mail:star",
    "mail:trash",
    "mail:restore",
    "mail:delete-forever",
    "mail:empty-trash",
    "mail:refresh",
    "mail:attachment",
    "mail:save-attachment",
    "mail:trust-sender",
    "attachment:bounds",
    "attachment:close",
    "window:open-message",
    "window:compose",
    "window:close",
    "compose:init",
    "compose:send",
    "compose:save",
    "compose:discard",
    "compose:pick-files",
    "compose:state",
    "web:bounds",
    "web:select",
    "web:reload",
]);
const EVENTS = new Set(["shell:state", "shell:theme", "shell:toast", "mail:accounts", "mail:counts", "mail:changed", "mail:select", "web:unread", "compose:command", "attachment:closed", "link:hover"]);

contextBridge.exposeInMainWorld("cs", {
    invoke: (channel: string, ...args: unknown[]): Promise<unknown> => {
        if (!INVOKE.has(channel)) return Promise.reject(new Error("channel not allowed"));
        return ipcRenderer.invoke(channel, ...args);
    },
    on: (channel: string, listener: (payload: unknown) => void): (() => void) => {
        if (!EVENTS.has(channel)) throw new Error("channel not allowed");
        const wrapped = (_e: IpcRendererEvent, payload: unknown) => listener(payload);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    },
});
