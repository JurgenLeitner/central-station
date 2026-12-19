/**
 * Network policy.
 *
 *  - App pages (cstation://) never touch the network.
 *  - API calls (Gmail API, Google sign-in, remote images the user allowed) go
 *    through an in-memory session without cookies or cache.
 *  - IMAP/SMTP use direct TLS sockets to the servers the user configured.
 *  - Web accounts (Tuta) may load their own service; other scripts, frames and
 *    connections are blocked.
 */

import {session, type Session} from "electron";

import {API_PARTITION, isTutaHost} from "./constants.js";
import type {Fetcher} from "./providers/types.js";

/** Chrome-like UA without "Electron/x" and app tokens (avoids a unique fingerprint). */
export const purifyUserAgent = (ua: string): string =>
    ua
        .replace(/\s?Electron\/[\d.]+/i, "")
        .replace(/\s?(central-station|centralstation|Central Station)\/[\d.]+/i, "")
        .replace(/\s{2,}/g, " ")
        .trim();

let apiSession: Session | null = null;

const api = (): Session => {
    if (!apiSession) {
        apiSession = session.fromPartition(API_PARTITION, {cache: false});
        apiSession.setUserAgent(purifyUserAgent(apiSession.getUserAgent()));
        apiSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
        apiSession.setPermissionCheckHandler(() => false);
    }
    return apiSession;
};

/** Fetch through the cookie-less API session. Only https is allowed. */
export const apiFetch: Fetcher = (url, init = {}) => {
    if (!url.startsWith("https://")) return Promise.reject(new Error("Only secure (https) connections are allowed."));
    return api().fetch(url, {...init, credentials: "omit", cache: "no-store", redirect: "follow"} as RequestInit);
};

/** App pages must never touch the network. */
export const lockDownAppSession = (s: Session): void => {
    s.webRequest.onBeforeRequest({urls: ["<all_urls>"]}, (details, callback) => {
        const ok = details.url.startsWith("cstation://") || details.url.startsWith("devtools://") || details.url.startsWith("data:") || details.url.startsWith("blob:");
        callback({cancel: !ok});
    });
};

const PASSTHROUGH = /^(data|blob|devtools|chrome-extension):/;

/** Decide a request from a web-account page. Exported for tests. */
export const decideWebRequest = (rawUrl: string, resourceType: string): boolean => {
    if (PASSTHROUGH.test(rawUrl)) return true;
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return false;
    }
    if (isTutaHost(url.hostname)) return url.protocol === "https:" || url.protocol === "wss:";
    // External images in mails shown by the service follow the service's own setting.
    return resourceType === "image" && url.protocol === "https:";
};

export const installWebPolicy = (s: Session): void => {
    s.setUserAgent(purifyUserAgent(s.getUserAgent()));
    s.webRequest.onBeforeRequest({urls: ["<all_urls>"]}, (details, callback) => callback({cancel: !decideWebRequest(details.url, details.resourceType)}));
};
