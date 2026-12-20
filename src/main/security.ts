/**
 * Security hardening applied to every web contents and session.
 * See SECURITY.md for the threat model.
 */

import fs from "node:fs";
import path from "node:path";
import {app, protocol, shell, type Session, type WebContents} from "electron";

import type {WebService} from "../shared/mail.js";
import {serviceOfHost, UI_ROOT, UI_SCHEME} from "./constants.js";
import {createLogger} from "./logger.js";
import {MAIL_CSP} from "./render.js";

const log = createLogger("security");

export const devToolsAllowed = (): boolean => !app.isPackaged || process.argv.includes("--cs-devtools");

/** Must run before app "ready". */
export const registerPrivilegedSchemes = (): void => {
    protocol.registerSchemesAsPrivileged([{scheme: UI_SCHEME, privileges: {standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: false}}]);
};

/** App pages: main window, compose and message windows. Message bodies only in frames from cstation://mail. */
const APP_CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src cstation://mail",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
].join("; ");

const VIEWER_CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src cstation://render",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
].join("; ");

const RENDER_CSP = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src blob:",
    "font-src 'self' data: blob:",
    "connect-src 'self' blob: data:",
    "frame-src 'self' about:",
    "child-src 'self' about:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors cstation://viewer",
].join("; ");

const HOST_CSP: Record<string, string> = {app: APP_CSP, viewer: VIEWER_CSP, render: RENDER_CSP};

const MIME: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".bcmap": "application/octet-stream",
    ".pfb": "application/octet-stream",
    ".ttf": "font/ttf",
    ".icc": "application/octet-stream",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".json": "application/json",
};

type Host = "app" | "viewer" | "render" | "mail";

/**
 * Serve bundled UI files over cstation://<host>/ with a strict per-host CSP.
 * "mail" serves rendered message bodies from memory (see render.ts).
 */
export const registerUiProtocol = (session: Session, hosts: ReadonlyArray<Host>, mailPage?: (id: string) => string | null): void => {
    const root = path.resolve(UI_ROOT);
    const allowed = new Set<string>(hosts);
    session.protocol.handle(UI_SCHEME, async (request) => {
        try {
            const url = new URL(request.url);
            if (!allowed.has(url.host) || request.method !== "GET") return new Response(null, {status: 404});
            if (url.host === "mail") {
                const id = url.pathname.replace(/^\/+/, "");
                const html = mailPage && /^[0-9a-f-]{36}$/.test(id) ? mailPage(id) : null;
                if (!html) return new Response("<!doctype html><p>This message is no longer loaded.</p>", {status: 404, headers: {"content-type": "text/html; charset=utf-8", "content-security-policy": MAIL_CSP}});
                return new Response(html, {
                    status: 200,
                    headers: {
                        "content-type": "text/html; charset=utf-8",
                        "content-security-policy": MAIL_CSP,
                        "x-content-type-options": "nosniff",
                        "referrer-policy": "no-referrer",
                        "cache-control": "no-store",
                    },
                });
            }
            const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
            const file = path.resolve(root, rel);
            if (!file.startsWith(root + path.sep)) return new Response(null, {status: 403});
            const type = MIME[path.extname(file).toLowerCase()];
            if (!type) return new Response(null, {status: 404});
            const body = await fs.promises.readFile(file);
            return new Response(body, {
                status: 200,
                headers: {
                    "content-type": type,
                    "content-security-policy": HOST_CSP[url.host] ?? APP_CSP,
                    "x-content-type-options": "nosniff",
                    "cross-origin-opener-policy": "same-origin",
                    "referrer-policy": "no-referrer",
                    "cache-control": "no-store",
                },
            });
        } catch {
            return new Response(null, {status: 404});
        }
    });
};

const SAFE_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

/** Open a URL in the user's default browser, only for safe schemes. */
export const openExternalSafely = (raw: string): void => {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return;
    }
    if (!SAFE_EXTERNAL_PROTOCOLS.has(url.protocol)) {
        log.warn("refused to open external URL with scheme", url.protocol);
        return;
    }
    void shell.openExternal(url.toString(), {activate: true}).catch((e) => log.warn("openExternal failed", e));
};

export const isUiUrl = (raw: string): boolean => {
    try {
        const u = new URL(raw);
        return u.protocol === `${UI_SCHEME}:` && ["app", "viewer", "render", "mail"].includes(u.host);
    } catch {
        return false;
    }
};

/** The web service an address belongs to, or null. */
export const serviceOfUrl = (raw: string): WebService | null => {
    try {
        const u = new URL(raw);
        return u.protocol === "https:" ? serviceOfHost(u.hostname) : null;
    } catch {
        return null;
    }
};

export interface GuardHooks {
    /** A link was clicked in a message body or a web account: http(s) / mailto. */
    externalLink: (url: string, from: WebContents) => void;
}

/** Global guards for every web contents created by the app. */
export const installWebContentsGuards = (hooks: GuardHooks): void => {
    app.on("web-contents-created", (_event, contents) => {
        contents.on("will-attach-webview", (e) => e.preventDefault());

        const webService = () => serviceOfUrl(contents.getURL() || "");
        const guardNavigation = (e: Electron.Event, url: string, isMainFrame: boolean): void => {
            const current = contents.getURL() || "";
            if (isUiUrl(current) || current === "") {
                if (isMainFrame && !isUiUrl(url) && current !== "") {
                    e.preventDefault();
                    if (/^(https?|mailto):/i.test(url)) hooks.externalLink(url, contents);
                }
                return;
            }
            // Web account views may move around their own service only.
            const service = webService();
            if (service && serviceOfUrl(url) === service) return;
            e.preventDefault();
            if (/^(https?|mailto):/i.test(url)) hooks.externalLink(url, contents);
        };
        contents.on("will-navigate", (e) => guardNavigation(e, e.url, true));
        contents.on("will-redirect", (e) => {
            if (e.isMainFrame) guardNavigation(e, e.url, true);
        });
        // Message-body frames (cstation://mail) must never navigate themselves.
        contents.on("will-frame-navigate", (e) => {
            if (e.isMainFrame) return;
            if (e.url.startsWith("cstation://mail/") || e.url.startsWith("cstation://render/") || /^about:(blank|srcdoc)$/.test(e.url)) return;
            if (webService()) return; // the service's own frames, such as sandboxed mail bodies
            e.preventDefault();
            if (/^(https?|mailto):/i.test(e.url)) hooks.externalLink(e.url, contents);
        });

        contents.setWindowOpenHandler(({url}) => {
            if (/^(https?|mailto):/i.test(url) && !(webService() === "tuta" && serviceOfUrl(url) === "tuta")) hooks.externalLink(url, contents);
            return {action: "deny"};
        });

        if (!devToolsAllowed()) contents.on("devtools-opened", () => contents.closeDevTools());
    });
};

/** App pages need no permissions at all. */
export const denyAllPermissions = (session: Session): void => {
    session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    session.setDevicePermissionHandler(() => false);
};

/** Web accounts (Tuta, Yahoo): notifications (if enabled), clipboard write and fullscreen only. */
export const applyWebPermissions = (session: Session, notificationsEnabled: () => boolean): void => {
    const decide = (permission: string): boolean => {
        switch (permission) {
            case "notifications":
                return notificationsEnabled();
            case "clipboard-sanitized-write":
            case "fullscreen":
                return true;
            default:
                return false;
        }
    };
    session.setPermissionRequestHandler((_wc, permission, callback) => callback(decide(permission)));
    session.setPermissionCheckHandler((_wc, permission) => decide(permission));
    session.setDevicePermissionHandler(() => false);
    session.setDisplayMediaRequestHandler((_req, callback) => callback({}));
};
