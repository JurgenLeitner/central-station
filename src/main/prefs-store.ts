import fs from "node:fs";
import path from "node:path";
import {EventEmitter} from "node:events";

import {defaultPrefs, mergePrefs, sanitizePrefs, type Prefs} from "../shared/prefs.js";
import {createLogger} from "./logger.js";

const log = createLogger("prefs");

/**
 * Preferences persisted as a small JSON file (`preferences.json`) in the data
 * directory. Writes are atomic (temp file + rename) and debounced.
 */
export class PrefsStore extends EventEmitter {
    private prefs: Prefs;
    private readonly file: string;
    private timer: NodeJS.Timeout | null = null;

    constructor(dataDir: string) {
        super();
        this.file = path.join(dataDir, "preferences.json");
        this.prefs = this.load();
    }

    private load(): Prefs {
        try {
            const raw = fs.readFileSync(this.file, "utf8");
            return sanitizePrefs(JSON.parse(raw));
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") log.warn("preferences unreadable, using defaults", e);
            return defaultPrefs();
        }
    }

    get(): Prefs {
        return structuredClone(this.prefs);
    }

    /** Apply a partial update. Emits "change" with (next, previous). */
    update(patch: unknown): Prefs {
        const previous = this.prefs;
        const next = mergePrefs(previous, patch);
        if (JSON.stringify(next) === JSON.stringify(previous)) return this.get();
        this.prefs = next;
        this.scheduleSave();
        this.emit("change", structuredClone(next), structuredClone(previous));
        return this.get();
    }

    private scheduleSave(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), 300);
    }

    flush(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        try {
            fs.mkdirSync(path.dirname(this.file), {recursive: true});
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(this.prefs, null, 2), "utf8");
            fs.renameSync(tmp, this.file);
        } catch (e) {
            log.error("failed to save preferences", e);
        }
    }

    reset(): void {
        this.prefs = defaultPrefs();
        try {
            fs.rmSync(this.file, {force: true});
        } catch {
            /* ignore */
        }
    }
}
