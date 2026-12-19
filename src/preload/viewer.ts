/**
 * Preload for attachment viewer windows (cstation://viewer) only.
 * Exposes a narrow, allow-listed bridge to the main frame. The render frame
 * that displays attachment contents runs on a different origin and gets nothing.
 */

import {contextBridge, ipcRenderer, type IpcRendererEvent} from "electron";

const INVOKE = new Set([
    "viewer:init",
    "viewer:file",
    "viewer:switch",
    "viewer:download",
    "viewer:reveal",
    "viewer:open-external",
    "viewer:fullscreen",
    "viewer:open-link",
]);
const EVENTS = new Set(["viewer:state", "viewer:theme", "viewer:key"]);

contextBridge.exposeInMainWorld("csViewer", {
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
