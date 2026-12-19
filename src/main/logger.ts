/**
 * Minimal local logger.
 *
 * Rules (see SECURITY.md):
 *  - never log URLs with paths/queries, page titles, e-mail addresses, cookies,
 *    tokens, headers or any page content;
 *  - only lifecycle events and sanitised error messages;
 *  - small rotating file (2 x 256 KB) inside the application data directory;
 *  - default level "warn".
 */

import fs from "node:fs";
import path from "node:path";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = {debug: 10, info: 20, warn: 30, error: 40};
const MAX_BYTES = 256 * 1024;

let logFile: string | null = null;
let minLevel: Level = "warn";

export const initLogger = (dir: string, level: Level = "warn"): void => {
    try {
        fs.mkdirSync(dir, {recursive: true});
        logFile = path.join(dir, "central-station.log");
        minLevel = level;
    } catch {
        logFile = null;
    }
};

export const logDir = (): string | null => (logFile ? path.dirname(logFile) : null);

/** Remove anything that could identify the user or reveal mailbox activity. */
export const sanitize = (input: unknown): string => {
    let s = input instanceof Error ? `${input.name}: ${input.message}` : String(input);
    s = s
        // URLs -> scheme://host only
        .replace(/\b([a-z][a-z0-9+.-]*):\/\/([^/\s"'<>]+)[^\s"'<>]*/gi, "$1://$2/…")
        // e-mail addresses
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "<email>")
        // long opaque tokens (session ids, keys)
        .replace(/\b[A-Za-z0-9_\-]{32,}\b/g, "<redacted>")
        // user home paths
        .replace(/([A-Za-z]:\\Users\\|\/home\/)[^\\/\s]+/g, "$1<user>");
    return s.length > 500 ? `${s.slice(0, 500)}…` : s;
};

const rotateIfNeeded = (): void => {
    if (!logFile) return;
    try {
        const {size} = fs.statSync(logFile);
        if (size > MAX_BYTES) {
            fs.renameSync(logFile, `${logFile}.1`);
        }
    } catch {
        /* file does not exist yet */
    }
};

const write = (level: Level, scope: string, args: unknown[]): void => {
    if (ORDER[level] < ORDER[minLevel]) return;
    const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${args.map(sanitize).join(" ")}\n`;
    if (!logFile) {
        if (level === "error") process.stderr.write(line);
        return;
    }
    try {
        rotateIfNeeded();
        fs.appendFileSync(logFile, line, {encoding: "utf8"});
    } catch {
        /* logging must never crash the app */
    }
};

export const createLogger = (scope: string) => ({
    debug: (...a: unknown[]) => write("debug", scope, a),
    info: (...a: unknown[]) => write("info", scope, a),
    warn: (...a: unknown[]) => write("warn", scope, a),
    error: (...a: unknown[]) => write("error", scope, a),
});
