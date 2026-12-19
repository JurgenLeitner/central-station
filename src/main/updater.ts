/**
 * Updates: asks GitHub for the newest Central Station release, and if it is
 * newer, asks whether to install it. On yes it downloads the right package for
 * this computer, verifies it against the release's SHA256SUMS file and starts
 * the normal installer (or the new portable / AppImage).
 *
 * When:
 *  - at every start (setting "Check for updates at start", on by default): silent
 *    unless a newer version exists; then it asks, and never installs without a yes;
 *  - whenever the user chooses "Check for updates".
 *
 * Privacy:
 *  - Uses its own in-memory session ("cs-updates"): no cookies, no cache, no
 *    mail data. The only requests are to api.github.com (release list) and
 *    GitHub's release-download hosts.
 *  - Sends nothing but a generic User-Agent; no account, mailbox or device data.
 *
 * Integrity: the download must match the SHA-256 listed in the release's
 * SHA256SUMS file, or it is deleted and nothing is run. Both come from the same
 * GitHub release over HTTPS, so this catches damaged or swapped files on the
 * way, not a compromised release. Builds are not code-signed.
 */

import {spawn} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {app, dialog, session, shell, type BrowserWindow, type MessageBoxOptions, type Session} from "electron";

import type {ShellToast} from "../shared/ipc.js";
import {RELEASES_URL, REPO} from "./constants.js";
import {createLogger} from "./logger.js";
import {openExternalSafely} from "./security.js";

const log = createLogger("updater");

const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_BYTES = 600 * 1024 * 1024;

// ------------------------------------------------------------------ versions

const parseVersion = (v: string): {nums: number[]; pre: string | null} | null => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
    return m ? {nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null} : null;
};

/** Semantic-version comparison; a release (1.2.0) is newer than its betas (1.2.0-beta.2). Exported for tests. */
export const isNewerVersion = (candidate: string, current: string): boolean => {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return (a.nums[i] ?? 0) > (b.nums[i] ?? 0);
    if (a.pre === b.pre) return false;
    if (a.pre === null) return true;
    if (b.pre === null) return false;
    return a.pre.localeCompare(b.pre, "en", {numeric: true}) > 0;
};

// ------------------------------------------------------------------ release data

interface Asset {
    name: string;
    url: string;
    size: number;
}

export interface Release {
    version: string;
    notes: string;
    assets: Asset[];
}

/** Validate GitHub's answer; only files of this repository's release are accepted. Exported for tests. */
export const parseRelease = (json: unknown): Release | null => {
    if (!json || typeof json !== "object") return null;
    const r = json as {tag_name?: unknown; body?: unknown; assets?: unknown; draft?: unknown; prerelease?: unknown};
    if (typeof r.tag_name !== "string" || r.draft === true || r.prerelease === true) return null;
    const version = r.tag_name.replace(/^v/, "");
    if (!parseVersion(version)) return null;
    const assets: Asset[] = Array.isArray(r.assets)
        ? r.assets.flatMap((a: unknown) => {
              const x = a as {name?: unknown; browser_download_url?: unknown; size?: unknown};
              if (typeof x.name !== "string" || typeof x.browser_download_url !== "string" || typeof x.size !== "number") return [];
              if (!x.browser_download_url.startsWith(`${DOWNLOAD_PREFIX}${r.tag_name}/`)) return [];
              if (!/^[\w.+-]+$/.test(x.name)) return [];
              return [{name: x.name, url: x.browser_download_url, size: x.size}];
          })
        : [];
    return {version, notes: typeof r.body === "string" ? r.body : "", assets};
};

/** "hash *file" / "hash  file" lines → map. Exported for tests. */
export const parseSums = (text: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
        const m = /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(line.trim());
        if (m) out.set(m[2]!, m[1]!.toLowerCase());
    }
    return out;
};

type Mode = "installer" | "portable" | "appimage" | "pacman" | "targz";

export interface Plan {
    mode: Mode;
    file: string;
    sums: string;
}

/** Which release file fits this copy of Central Station. Exported for tests. */
export const choosePlan = (version: string, env: {platform: NodeJS.Platform; arch: string; portable: boolean; appImage: boolean; execPath: string}): Plan | null => {
    switch (env.platform) {
        case "win32":
            return env.portable ? {mode: "portable", file: `CentralStation-Portable-${version}.exe`, sums: "SHA256SUMS-windows.txt"} : {mode: "installer", file: `CentralStation-Setup-${version}.exe`, sums: "SHA256SUMS-windows.txt"};
        case "linux":
            if (env.arch !== "x64") return null;
            if (env.appImage) return {mode: "appimage", file: `CentralStation-${version}-x86_64.AppImage`, sums: "SHA256SUMS-linux.txt"};
            if (env.execPath.startsWith("/opt/") || env.execPath.startsWith("/usr/")) return {mode: "pacman", file: `central-station-${version}-x64.pacman`, sums: "SHA256SUMS-linux.txt"};
            return {mode: "targz", file: `CentralStation-${version}-x64.tar.gz`, sums: "SHA256SUMS-linux.txt"};
        default:
            return null;
    }
};

// ------------------------------------------------------------------ network

let updateSession: Session | null = null;
const net = (): Session => {
    if (!updateSession) {
        updateSession = session.fromPartition("cs-updates", {cache: false});
        updateSession.setUserAgent("CentralStation-Updater");
        updateSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
        updateSession.setPermissionCheckHandler(() => false);
    }
    return updateSession;
};

const get = async (url: string, accept: string): Promise<Response> => {
    const res = await net().fetch(url, {headers: {Accept: accept}, credentials: "omit", cache: "no-store"});
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res;
};

const sha256File = async (file: string): Promise<string> => {
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest("hex");
};

/** Stream to `<target>.part`, hashing as it goes; rename only when the hash matches. */
const download = async (asset: Asset, target: string, expected: string, onProgress: (fraction: number) => void): Promise<void> => {
    if (asset.size > MAX_BYTES) throw new Error("The download is unexpectedly large.");
    if (fs.existsSync(target) && (await sha256File(target)) === expected) return; // already downloaded and intact
    const part = `${target}.part`;
    const res = await get(asset.url, "application/octet-stream");
    if (!res.body) throw new Error("Empty download");
    const total = asset.size || Number(res.headers.get("content-length")) || 0;
    const hash = crypto.createHash("sha256");
    const out = fs.createWriteStream(part, {mode: 0o644});
    let received = 0;
    try {
        const reader = res.body.getReader();
        for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > MAX_BYTES) throw new Error("The download is unexpectedly large.");
            hash.update(value);
            if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
            if (total) onProgress(Math.min(1, received / total));
        }
        await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    } catch (e) {
        out.destroy();
        fs.rmSync(part, {force: true});
        throw e;
    }
    if (hash.digest("hex") !== expected) {
        fs.rmSync(part, {force: true});
        throw new ChecksumError();
    }
    fs.rmSync(target, {force: true});
    fs.renameSync(part, target);
};

class ChecksumError extends Error {
    constructor() {
        super("checksum mismatch");
    }
}

// ------------------------------------------------------------------ flow

export interface UpdateUi {
    parent: () => BrowserWindow | null;
    toast: (t: ShellToast) => void;
    /** Start-up check: say nothing unless there is a newer version the user has not skipped. */
    silent?: boolean;
    skipped?: string;
    onSkip?: (version: string) => void;
}

let busy = false;

const ask = async (ui: UpdateUi, opts: MessageBoxOptions): Promise<number> => {
    const p = ui.parent();
    const o = {title: "Central Station updates", noLink: true, ...opts};
    return (p && !p.isDestroyed() ? await dialog.showMessageBox(p, o) : await dialog.showMessageBox(o)).response;
};

const progress = (ui: UpdateUi, value: number): void => {
    const p = ui.parent();
    if (p && !p.isDestroyed()) p.setProgressBar(value);
};

const excerpt = (notes: string): string => {
    const text = notes
        .replace(/\r/g, "")
        .replace(/^#+\s*/gm, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim();
    return text.length > 700 ? `${text.slice(0, 700).trimEnd()}…` : text;
};

const targetDir = (plan: Plan): string => {
    if (plan.mode === "portable") return process.env["PORTABLE_EXECUTABLE_DIR"] || app.getPath("downloads");
    if (plan.mode === "appimage") return path.dirname(process.env["APPIMAGE"] || app.getPath("downloads"));
    return app.getPath("downloads");
};

const describe = (plan: Plan): string =>
    ({
        installer: "Central Station will download the installer, check it, then close and start the installer. Your settings and sign-in are kept.",
        portable: "Central Station will download the new portable file into the same folder as this one, so it keeps using the same CentralStation-data folder, and then start it.",
        appimage: "Central Station will download the new AppImage next to this one and then start it.",
        pacman: "Central Station will download the package to your Downloads folder; you then install it with pacman.",
        targz: "Central Station will download the archive to your Downloads folder; unpack it over your current copy.",
    })[plan.mode];

const offerReleasesPage = async (ui: UpdateUi, message: string, detail: string): Promise<void> => {
    if ((await ask(ui, {type: "warning", message, detail, buttons: ["Close", "Open releases page"], defaultId: 1, cancelId: 0})) === 1) openExternalSafely(RELEASES_URL);
};

export const checkForUpdates = async (ui: UpdateUi): Promise<void> => {
    if (busy) {
        ui.toast({kind: "info", message: "Central Station is already checking for or downloading an update."});
        return;
    }
    busy = true;
    try {
        await run(ui);
    } finally {
        busy = false;
        progress(ui, -1);
    }
};

const run = async (ui: UpdateUi): Promise<void> => {
    const current = app.getVersion();
    let release: Release | null;
    try {
        release = parseRelease(await (await get(API_LATEST, "application/vnd.github+json")).json());
    } catch (e) {
        log.warn("update check failed", (e as Error).message);
        if (ui.silent) return;
        await offerReleasesPage(ui, "Could not check for updates", "GitHub could not be reached. Check your connection and try again, or open the releases page in your browser.");
        return;
    }
    if (!release) {
        if (ui.silent) return;
        await offerReleasesPage(ui, "Could not read the latest release", "The release information from GitHub was not in the expected form.");
        return;
    }
    if (!isNewerVersion(release.version, current) || (ui.silent && ui.skipped === release.version)) {
        if (ui.silent) return;
        await ask(ui, {type: "info", message: "Central Station is up to date", detail: `You have version ${current}, the newest release.`, buttons: ["OK"]});
        return;
    }

    const plan = app.isPackaged
        ? choosePlan(release.version, {platform: process.platform, arch: process.arch, portable: !!process.env["PORTABLE_EXECUTABLE_FILE"], appImage: !!process.env["APPIMAGE"], execPath: process.execPath})
        : null;
    const asset = plan && release.assets.find((a) => a.name === plan.file);
    const sumsAsset = plan && release.assets.find((a) => a.name === plan.sums);
    const notes = excerpt(release.notes);
    if (!plan || !asset || !sumsAsset) {
        if (ui.silent && !app.isPackaged) return;
        await offerReleasesPage(
            ui,
            `Central Station ${release.version} is available`,
            `You have ${current}.${notes ? `\n\n${notes}` : ""}\n\n${app.isPackaged ? "There is no download for this computer in that release yet." : "This is a development build; update it from source."}`,
        );
        return;
    }

    const sizeMb = Math.round(asset.size / (1024 * 1024));
    const buttons = ["Later", "Release notes", plan.mode === "installer" ? "Download and install" : "Download", ...(ui.silent ? ["Skip this version"] : [])];
    const choice = await ask(ui, {
        type: "info",
        message: `Central Station ${release.version} is available`,
        detail: `You have ${current}.${notes ? `\n\n${notes}` : ""}\n\n${describe(plan)} (${sizeMb} MB)\n\nInstall it now?`,
        buttons,
        defaultId: 2,
        cancelId: 0,
    });
    if (choice === 3) ui.onSkip?.(release.version);
    if (choice === 1) openExternalSafely(`https://github.com/${REPO}/releases/tag/v${release.version}`);
    if (choice !== 2) return;

    const dir = targetDir(plan);
    const target = path.join(dir, plan.file);
    try {
        const expected = parseSums(await (await get(sumsAsset.url, "text/plain")).text()).get(plan.file);
        if (!expected) throw new Error(`${plan.sums} does not list ${plan.file}`);
        ui.toast({kind: "info", message: `Downloading Central Station ${release.version} (${sizeMb} MB)…`});
        fs.mkdirSync(dir, {recursive: true});
        await download(asset, target, expected, (f) => progress(ui, f));
    } catch (e) {
        progress(ui, -1);
        if (e instanceof ChecksumError) {
            await ask(ui, {type: "error", message: "The download did not pass the check", detail: `${plan.file} does not match the checksum published with the release, so it was deleted and nothing was installed. Try again later.`, buttons: ["OK"]});
        } else {
            log.warn("update download failed", (e as Error).message);
            await offerReleasesPage(ui, "The update could not be downloaded", `${(e as Error).message}\n\nYou can download it from the releases page instead.`);
        }
        return;
    }
    progress(ui, -1);
    log.info(`downloaded and verified ${plan.file}`);
    await finish(ui, plan, target, release.version);
};

const startAndQuit = (file: string): void => {
    spawn(file, [], {detached: true, stdio: "ignore"}).unref();
    app.quit();
};

const finish = async (ui: UpdateUi, plan: Plan, target: string, version: string): Promise<void> => {
    const verified = "Downloaded and checked against the release's SHA-256 checksum.";
    try {
        switch (plan.mode) {
            case "installer": {
                const r = await ask(ui, {type: "question", message: `Install Central Station ${version} now?`, detail: `${verified}\n\nCentral Station will close and the installer will start. Your settings and sign-in are kept.\n\nThe installer is in your Downloads folder if you choose Later.`, buttons: ["Later", "Install now"], defaultId: 1, cancelId: 0});
                if (r === 1) startAndQuit(target);
                else shell.showItemInFolder(target);
                return;
            }
            case "portable":
            case "appimage": {
                if (plan.mode === "appimage") fs.chmodSync(target, 0o755);
                const r = await ask(ui, {type: "question", message: `Start Central Station ${version} now?`, detail: `${verified}\n\nSaved as ${target}. Once the new version works you can delete the old file (${path.basename(process.env["PORTABLE_EXECUTABLE_FILE"] || process.env["APPIMAGE"] || "")}).`, buttons: ["Later", "Start new version"], defaultId: 1, cancelId: 0});
                if (r === 1) startAndQuit(target);
                else shell.showItemInFolder(target);
                return;
            }
            case "pacman":
                await ask(ui, {type: "info", message: `Central Station ${version} is downloaded`, detail: `${verified}\n\nInstall it with:\nsudo pacman -U "${target}"\n\nthen restart Central Station.`, buttons: ["OK"]});
                shell.showItemInFolder(target);
                return;
            case "targz":
                await ask(ui, {type: "info", message: `Central Station ${version} is downloaded`, detail: `${verified}\n\nUnpack ${plan.file} over your current copy of Central Station, then restart it.`, buttons: ["OK"]});
                shell.showItemInFolder(target);
                return;
        }
    } catch (e) {
        log.warn("could not start update", (e as Error).message);
        await ask(ui, {type: "error", message: "The update could not be started", detail: `${(e as Error).message}\n\nThe file is at ${target}.`, buttons: ["OK"]});
        shell.showItemInFolder(target);
    }
};
