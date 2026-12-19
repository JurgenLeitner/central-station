/**
 * Google sign-in for installed apps: the system browser + a loopback redirect
 * (http://127.0.0.1:<random port>) + PKCE. Google's own sign-in page handles the
 * password and 2-step verification; Central Station only receives an
 * authorisation code, exchanges it for tokens and keeps the refresh token in the
 * encrypted vault.
 *
 * Each user brings their own Google Cloud OAuth client (see docs/GOOGLE_SETUP.md),
 * so no client id or secret is shipped with the app.
 */

import crypto from "node:crypto";
import http from "node:http";

import {createLogger} from "./logger.js";
import type {GoogleClient} from "./vault.js";
import {AuthError, type Fetcher} from "./providers/types.js";

const log = createLogger("oauth");

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
/** Full Gmail access: reading, sending, drafts, Trash and deleting forever. */
export const GMAIL_SCOPE = "https://mail.google.com/";

const b64url = (buf: Buffer): string => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const pkcePair = (): {verifier: string; challenge: string} => {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    return {verifier, challenge};
};

export const buildAuthUrl = (clientId: string, redirectUri: string, challenge: string, state: string, loginHint?: string): string => {
    const u = new URL(GOOGLE_AUTH_URL);
    u.searchParams.set("client_id", clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", GMAIL_SCOPE);
    u.searchParams.set("code_challenge", challenge);
    u.searchParams.set("code_challenge_method", "S256");
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("prompt", "consent select_account");
    u.searchParams.set("state", state);
    if (loginHint) u.searchParams.set("login_hint", loginHint);
    return u.toString();
};

const PAGE = (title: string, text: string): string =>
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f6f2eb;color:#2a2521}div{max-width:420px;text-align:center}h1{font-size:22px}</style></head><body><div><h1>${title}</h1><p>${text}</p></div></body></html>`;

export interface Tokens {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
}

/** Run the browser sign-in. Resolves with tokens, or rejects (cancelled, timed out, refused). */
export const signInWithGoogle = async (
    client: GoogleClient,
    openBrowser: (url: string) => void,
    fetcher: Fetcher,
    loginHint?: string,
    timeoutMs = 5 * 60_000,
): Promise<Tokens> => {
    const {verifier, challenge} = pkcePair();
    const state = b64url(crypto.randomBytes(24));
    let server: http.Server | null = null;
    try {
        const code = await new Promise<{code: string; redirectUri: string}>((resolve, reject) => {
            let redirectUri = "";
            const timer = setTimeout(() => reject(new Error("The Google sign-in was not completed in time.")), timeoutMs);
            server = http.createServer((req, res) => {
                const url = new URL(req.url ?? "/", "http://127.0.0.1");
                if (url.pathname !== "/") {
                    res.writeHead(404).end();
                    return;
                }
                const error = url.searchParams.get("error");
                const got = url.searchParams.get("code");
                if (url.searchParams.get("state") !== state) {
                    res.writeHead(400, {"content-type": "text/html; charset=utf-8"}).end(PAGE("Sign-in not recognised", "Please start the sign-in again from Central Station."));
                    return;
                }
                clearTimeout(timer);
                if (error || !got) {
                    res.writeHead(200, {"content-type": "text/html; charset=utf-8"}).end(PAGE("Sign-in cancelled", "You can close this tab and return to Central Station."));
                    reject(new Error(error === "access_denied" ? "Access was not granted." : "Google did not complete the sign-in."));
                    return;
                }
                res.writeHead(200, {"content-type": "text/html; charset=utf-8"}).end(PAGE("Signed in", "You can close this tab and return to Central Station."));
                resolve({code: got, redirectUri});
            });
            server.on("error", (e) => {
                clearTimeout(timer);
                reject(e);
            });
            server.listen(0, "127.0.0.1", () => {
                const addr = server!.address();
                const port = typeof addr === "object" && addr ? addr.port : 0;
                redirectUri = `http://127.0.0.1:${port}`;
                openBrowser(buildAuthUrl(client.clientId, redirectUri, challenge, state, loginHint));
            });
        });
        const res = await fetcher(GOOGLE_TOKEN_URL, {
            method: "POST",
            headers: {"content-type": "application/x-www-form-urlencoded"},
            body: new URLSearchParams({
                code: code.code,
                client_id: client.clientId,
                client_secret: client.clientSecret,
                redirect_uri: code.redirectUri,
                grant_type: "authorization_code",
                code_verifier: verifier,
            }).toString(),
        });
        const json = (await res.json().catch(() => ({}))) as {access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string; scope?: string};
        if (!res.ok || !json.access_token) {
            log.warn("token exchange failed", res.status, json.error ?? "");
            throw new Error(json.error === "invalid_client" ? "Google did not accept the client ID or secret. Check them in Settings → Accounts." : `Google refused the sign-in (${json.error ?? res.status}).`);
        }
        if (!json.refresh_token) throw new Error("Google did not return a long-lived sign-in. Remove Central Station from your Google account's third-party access and try again.");
        if (json.scope && !json.scope.split(" ").includes(GMAIL_SCOPE)) throw new Error("Gmail access was not granted. Tick the Gmail permission on Google's consent screen.");
        return {accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000};
    } finally {
        (server as http.Server | null)?.close();
    }
};

/** Exchange a refresh token for a fresh access token. */
export const refreshAccessToken = async (client: GoogleClient, refreshToken: string, fetcher: Fetcher): Promise<{accessToken: string; expiresAt: number}> => {
    let res: Response;
    try {
        res = await fetcher(GOOGLE_TOKEN_URL, {
            method: "POST",
            headers: {"content-type": "application/x-www-form-urlencoded"},
            body: new URLSearchParams({client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token"}).toString(),
        });
    } catch (e) {
        throw new Error(`Google could not be reached (${(e as Error).message}).`);
    }
    const json = (await res.json().catch(() => ({}))) as {access_token?: string; expires_in?: number; error?: string};
    if (!res.ok || !json.access_token) {
        if (json.error === "invalid_grant" || json.error === "invalid_client" || json.error === "unauthorized_client") {
            throw new AuthError("Google needs you to sign in again (the sign-in expired or was revoked).");
        }
        throw new Error(`Google refused to renew the sign-in (${json.error ?? res.status}).`);
    }
    return {accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000};
};

export const revokeToken = async (token: string, fetcher: Fetcher): Promise<void> => {
    try {
        await fetcher(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(token)}`, {method: "POST", headers: {"content-type": "application/x-www-form-urlencoded"}});
    } catch {
        /* best effort */
    }
};
