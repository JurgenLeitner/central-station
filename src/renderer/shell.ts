/** Main window: accounts column, message list, preview, website host, settings, toasts, badge. */

import type {ChangedEvent, SelectRequest, ShellState, ShellTheme, ShellToast} from "../shared/ipc.js";
import {localiseTitles, platformKeys} from "../shared/keys.js";
import {displayName, FILTER_LABELS, FILTERS, FOLDER_LABELS, FOLDERS, SECTION_LABELS, SECTIONS, type SectionDots, type SectionId, type AccountInfo, type AllFolderCounts, type FilterId, type FolderId, type ListPage, type MessageDetail, type MessageSummary} from "../shared/mail.js";
import type {Prefs} from "../shared/prefs.js";
import {action, applyThemeVars, bridge, contextMenu, errorText, formatBytes, fullDate, h, icon, iconButton, invoke, listDate, showLinkHints} from "./dom.js";
import {setIcon, type IconName} from "./icons.js";
import {SettingsPanel} from "./settings.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const root = document.documentElement;
const settings = new SettingsPanel($("settings-nav"), $("settings-body"));
const FOLDER_ICONS: Record<FolderId, IconName> = {inbox: "inbox", sent: "send", drafts: "drafts", starred: "star", trash: "trash"};
const DEFAULT_WIDTHS = {accounts: 248, list: 400};

let state: ShellState | null = null;
let prefs: Prefs | null = null;
let lastBadge = -1;
let lastThemeKey = "";

// ------------------------------------------------------------------ mail state

let accounts: AccountInfo[] = [];
let counts: Record<string, AllFolderCounts> = {};
let webUnread: Record<string, number> = {};
let current: {accountId: string; folder: FolderId | null} | null = null;
let items: MessageSummary[] = [];
let nextCursor: string | null = null;
let query = "";
let filter: FilterId = "all";
/** Gmail's inbox sections per account; empty for servers without them. */
let sections: Record<string, SectionDots> = {};
let section: SectionId = "primary";
let listBusy = false;
let listError: string | null = null;
let listFromCache = false;
let listToken = 0;
let selectedId: string | null = null;
const checked = new Set<string>();
let anchorId: string | null = null;
/** Messages removed here: kept out of the list while the server catches up. Cleared with each new folder, section or filter. */
const gone = new Set<string>();
let topUpTimer: ReturnType<typeof setTimeout> | null = null;
/** Below this many rows, a removal tops the list up straight away instead of after a pause. */
const TOP_UP_BELOW = 10;
const TOP_UP_PAUSE_MS = 4000;
let detail: MessageDetail | null = null;
let detailToken = 0;
let readTimer: ReturnType<typeof setTimeout> | null = null;

const account = (id: string | undefined | null): AccountInfo | undefined => accounts.find((a) => a.id === id);
const currentAccount = (): AccountInfo | undefined => account(current?.accountId);
const expanded = (): Set<string> => new Set(prefs?.layout.expanded ?? []);

const totalUnread = (): number => {
    let n = 0;
    for (const a of accounts) n += a.kind === "web" ? (webUnread[a.id] ?? 0) : (counts[a.id]?.inbox.unread ?? 0);
    return n;
};

// ------------------------------------------------------------------ title bar

setIcon($("brand-mark"), "brand");
setIcon($("btn-reload"), "reload");
setIcon($("btn-settings"), "settings");
setIcon($("btn-theme"), "moon");

const reloadCurrent = (): void => {
    const acc = currentAccount();
    if (acc?.kind === "web") void invoke("web:reload", acc.id);
    else void refreshAll();
};
$("btn-reload").addEventListener("click", reloadCurrent);
$("btn-theme").addEventListener("click", () => void action("toggle-theme-mode"));
$("btn-settings").addEventListener("click", () => void action(state?.settingsOpen ? "close-settings" : "open-settings"));
$("chip-storage").addEventListener("click", () => {
    void action("open-settings").then(() => settings.showSection("storage"));
});

const updateTitle = (): void => {
    const acc = currentAccount();
    const label = state?.settingsOpen ? "Settings" : acc ? (acc.kind === "web" || !current?.folder ? acc.email : `${acc.email} · ${FOLDER_LABELS[current.folder]}`) : "";
    $("tb-view-label").textContent = label;
    const total = totalUnread();
    const c = $("tb-count");
    c.hidden = !!state?.settingsOpen || total <= 0;
    c.textContent = total > 999 ? "999+" : String(total);
    c.title = `${total} unread across all inboxes`;
    document.title = total > 0 ? `(${total}) Central Station` : "Central Station";
};

const refreshAll = async (): Promise<void> => {
    root.dataset["loading"] = "true";
    try {
        await invoke("mail:refresh", null);
        if (current?.folder) await loadList(false, true);
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
    } finally {
        root.dataset["loading"] = "false";
    }
};

// ------------------------------------------------------------------ theme & state

const applyTheme = (t: ShellTheme): void => {
    applyThemeVars(t);
    setIcon($("btn-theme"), t.mode === "dark" ? "sun" : "moon");
    $("btn-theme").title = platformKeys(t.mode === "dark" ? "Switch to light theme (Ctrl+Shift+L)" : "Switch to dark theme (Ctrl+Shift+L)", state?.platform ?? "");
    lastBadge = -1;
    renderBadge(totalUnread());
    // Message bodies are rendered for the theme; reload the open one when the theme really changed.
    const key = JSON.stringify(t.vars);
    if (lastThemeKey && key !== lastThemeKey && detail && current?.folder) void openDetail(detail.id, detail.imagesShown, true);
    lastThemeKey = key;
};

const applyState = (s: ShellState): void => {
    const prev = state;
    state = s;
    root.dataset["integrated"] = String(s.integratedTitleBar);
    if (root.dataset["platform"] !== s.platform) {
        root.dataset["platform"] = s.platform;
        localiseTitles(document, s.platform);
    }
    $("chip-offline").hidden = s.online;
    $("chip-storage").hidden = !s.storageWarning;
    $("chip-storage").title = s.storageWarning ?? "";
    $("btn-settings").setAttribute("aria-pressed", String(s.settingsOpen));

    const panel = $("settings");
    if (s.settingsOpen && !prev?.settingsOpen) {
        panel.hidden = false;
        $("mail").hidden = true;
        void settings.open(s.settingsSection ?? undefined);
    } else if (s.settingsOpen && s.settingsSection && s.settingsSection !== prev?.settingsSection) {
        settings.showSection(s.settingsSection);
    } else if (!s.settingsOpen) {
        panel.hidden = true;
        if ($("mail").hidden) {
            $("mail").hidden = false;
            void reloadPrefs();
            reportWebBounds();
        }
    }
    updateTitle();
};

const reloadPrefs = async (): Promise<void> => {
    prefs = await invoke<Prefs>("prefs:get");
    applyWidths();
    renderSidebar();
    renderItems();
    if (detail && detail.blockedImages > 0 && !detail.imagesShown && prefs.reading.remoteImages === "always") void openDetail(detail.id, true, true);
};

// ------------------------------------------------------------------ badge (drawn here, applied by main)

const renderBadge = (count: number): void => {
    if (count === lastBadge) return;
    lastBadge = count;
    if (count <= 0) {
        void invoke("badge:set", 0, null);
        return;
    }
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const css = getComputedStyle(root);
    ctx.fillStyle = css.getPropertyValue("--c-accent").trim() || "#a64f2a";
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = css.getPropertyValue("--c-accent-text").trim() || "#ffffff";
    const label = count > 99 ? "99+" : String(count);
    ctx.font = `700 ${label.length > 2 ? 12 : label.length > 1 ? 16 : 19}px "Inter CS", "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, size / 2, size / 2 + 1);
    void invoke("badge:set", count, canvas.toDataURL("image/png"));
};

// ------------------------------------------------------------------ toasts

const toast = (t: ShellToast): void => {
    const host = $("toasts");
    const iconEl = h("span", {class: "t-icon"});
    setIcon(iconEl, t.kind === "success" ? "check" : t.kind === "warning" ? "warning" : t.kind === "error" ? "error" : "info");
    const close = iconButton("close", "Dismiss", () => el.remove());
    const el = h(
        "div",
        {class: `toast ${t.kind}`},
        iconEl,
        h("div", {class: "t-msg"}, t.message),
        t.action && t.actionLabel ? h("button", {class: "btn", on: {click: () => void action(t.action!)}}, t.actionLabel) : null,
        close,
    );
    host.append(el);
    while (host.children.length > 3) host.firstElementChild?.remove();
    setTimeout(() => el.remove(), t.kind === "error" || t.kind === "warning" ? 9000 : 5000);
};

// ------------------------------------------------------------------ column widths

const applyWidths = (): void => {
    const l = prefs?.layout;
    $("mail").style.setProperty("--w-accounts", `${l?.accountsWidth ?? DEFAULT_WIDTHS.accounts}px`);
    $("mail").style.setProperty("--w-list", `${l?.listWidth ?? DEFAULT_WIDTHS.list}px`);
};

const splitter = (el: HTMLElement, which: "accounts" | "list"): void => {
    el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        el.classList.add("dragging");
        const varName = which === "accounts" ? "--w-accounts" : "--w-list";
        const start = e.clientX;
        const startW = parseFloat(getComputedStyle($("mail")).getPropertyValue(varName)) || DEFAULT_WIDTHS[which];
        const [min, max] = which === "accounts" ? [180, 420] : [260, 720];
        let w = startW;
        const move = (ev: PointerEvent) => {
            w = Math.round(Math.min(max, Math.max(min, startW + ev.clientX - start)));
            $("mail").style.setProperty(varName, `${w}px`);
            reportWebBounds();
        };
        const up = () => {
            el.classList.remove("dragging");
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", up);
            void invoke<Prefs>("prefs:set", {layout: which === "accounts" ? {accountsWidth: w} : {listWidth: w}}).then((p) => (prefs = p));
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
    });
    el.addEventListener("dblclick", () => {
        void invoke<Prefs>("prefs:set", {layout: which === "accounts" ? {accountsWidth: DEFAULT_WIDTHS.accounts} : {listWidth: DEFAULT_WIDTHS.list}}).then((p) => {
            prefs = p;
            applyWidths();
            reportWebBounds();
        });
    });
};
splitter($("split-1"), "accounts");
splitter($("split-2"), "list");

// ------------------------------------------------------------------ sidebar

let dragId: string | null = null;

const initials = (a: AccountInfo): string => {
    const base = (a.name || a.email).trim();
    const parts = base.split(/[\s@._-]+/).filter(Boolean);
    return ((parts[0]?.[0] ?? "?") + (parts.length > 1 && a.name ? (parts[1]?.[0] ?? "") : "")).toUpperCase();
};

const setExpanded = (id: string, open: boolean): void => {
    const set = expanded();
    if (open) set.add(id);
    else set.delete(id);
    void invoke<Prefs>("prefs:set", {layout: {expanded: [...set]}}).then((p) => {
        prefs = p;
    });
    if (prefs) prefs.layout.expanded = [...set];
};

const accountMenu = (a: AccountInfo, x: number, y: number): void => {
    const sameGroup = accounts.filter((o) => o.gmail === a.gmail);
    const idx = sameGroup.indexOf(a);
    contextMenu(x, y, [
        ...(a.kind !== "web"
            ? [
                  {label: "Write a message", run: () => void invoke("window:compose", "new", a.id)},
                  {label: "Check for new mail", run: () => void invoke("mail:refresh", a.id)},
                  "sep" as const,
              ]
            : [{label: "Reload", run: () => void invoke("web:reload", a.id)}, "sep" as const]),
        {label: "Move up", disabled: idx <= 0, run: () => void moveAccount(a.id, -1)},
        {label: "Move down", disabled: idx < 0 || idx >= sameGroup.length - 1, run: () => void moveAccount(a.id, 1)},
        "sep",
        ...(a.status === "needs-login" || a.status === "error" ? [{label: "Sign in again", run: () => void settings.relogin(a)}] : []),
        {label: "Account settings", run: () => void action("open-settings").then(() => settings.showSection("accounts"))},
        {label: "Remove account…", danger: true, run: () => void invoke("accounts:remove", a.id)},
    ]);
};

const moveAccount = async (id: string, delta: number): Promise<void> => {
    const ids = accounts.map((a) => a.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await invoke("accounts:reorder", ids);
};

const reorderDrop = (targetId: string, after: boolean): void => {
    if (!dragId || dragId === targetId) return;
    const ids = accounts.map((a) => a.id).filter((x) => x !== dragId);
    let at = ids.indexOf(targetId);
    if (after) at += 1;
    ids.splice(at, 0, dragId);
    void invoke("accounts:reorder", ids);
};

const accountBlock = (a: AccountInfo): HTMLElement => {
    const isOpen = a.kind !== "web" && expanded().has(a.id);
    const unread = a.kind === "web" ? (webUnread[a.id] ?? 0) : (counts[a.id]?.inbox.unread ?? 0);
    const chevron = h("span", {class: "acct-chevron"});
    if (a.kind !== "web") setIcon(chevron, "chevronRight");
    const warn = a.status === "needs-login" || a.status === "error";
    const head = h(
        "button",
        {
            class: "acct-head",
            "aria-current": String(current?.accountId === a.id && (a.kind === "web" || !isOpen)),
            "aria-expanded": a.kind === "web" ? undefined : String(isOpen),
            title: a.statusDetail ? `${a.email}\n${a.statusDetail}` : a.email,
            on: {
                click: () => {
                    if (a.kind === "web") return void selectWeb(a.id);
                    const open = !expanded().has(a.id);
                    setExpanded(a.id, open);
                    if (open && current?.accountId !== a.id) void selectFolder(a.id, "inbox");
                    renderSidebar();
                },
                contextmenu: (e) => {
                    e.preventDefault();
                    const m = e as MouseEvent;
                    accountMenu(a, m.clientX, m.clientY);
                },
            },
        },
        chevron,
        h("span", {class: "acct-avatar", style: a.color ? {"--acct-color": a.color} : {}}, a.kind === "web" ? icon("globe") : initials(a)),
        h("span", {class: "acct-text"}, h("span", {class: "acct-name"}, a.name || a.email), a.name ? h("span", {class: "acct-mail"}, a.email) : null),
        warn ? h("span", {class: "acct-warn", title: a.statusDetail || "Sign in again"}, icon("warning")) : null,
        !isOpen && unread > 0 ? h("span", {class: "badge"}, unread > 999 ? "999+" : String(unread)) : null,
    );
    const block = h("div", {class: "acct", "data-open": String(isOpen), draggable: "true", "data-id": a.id}, head);
    if (isOpen) {
        block.append(
            h(
                "div",
                {class: "folders", role: "list"},
                ...FOLDERS.filter((f) => f !== "starred" || a.gmail || !!counts[a.id]?.starred).map((f) => {
                    const c = counts[a.id]?.[f];
                    const n = f === "drafts" ? (c?.total ?? 0) : f === "inbox" ? (c?.unread ?? 0) : 0;
                    return h(
                        "button",
                        {
                            class: "folder",
                            role: "listitem",
                            "aria-current": current?.accountId === a.id && current.folder === f ? "page" : undefined,
                            on: {
                                click: () => void selectFolder(a.id, f),
                                contextmenu: (e) => {
                                    if (f !== "trash") return;
                                    e.preventDefault();
                                    const m = e as MouseEvent;
                                    contextMenu(m.clientX, m.clientY, [{label: "Empty Trash…", danger: true, run: () => void emptyTrash(a.id)}]);
                                },
                            },
                        },
                        icon(FOLDER_ICONS[f]),
                        h("span", {class: "label"}, FOLDER_LABELS[f]),
                        n > 0 ? h("span", {class: `badge ${f === "drafts" ? "soft" : ""}`}, n > 999 ? "999+" : String(n)) : null,
                    );
                }),
            ),
        );
    }
    // Drag to reorder (within the same group: Gmail above the line, others below).
    block.addEventListener("dragstart", (e) => {
        dragId = a.id;
        block.classList.add("dragging");
        e.dataTransfer?.setData("text/plain", a.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    });
    block.addEventListener("dragend", () => {
        dragId = null;
        block.classList.remove("dragging");
    });
    block.addEventListener("dragover", (e) => {
        const src = account(dragId);
        if (!src || src.id === a.id || src.gmail !== a.gmail) return;
        e.preventDefault();
        const r = block.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        block.classList.toggle("drag-over-top", !after);
        block.classList.toggle("drag-over-bottom", after);
    });
    block.addEventListener("dragleave", () => block.classList.remove("drag-over-top", "drag-over-bottom"));
    block.addEventListener("drop", (e) => {
        e.preventDefault();
        const after = block.classList.contains("drag-over-bottom");
        block.classList.remove("drag-over-top", "drag-over-bottom");
        reorderDrop(a.id, after);
    });
    return block;
};

const renderSidebar = (): void => {
    const col = $("col-accounts");
    const scroll = col.querySelector(".side-scroll")?.scrollTop ?? 0;
    const gmail = accounts.filter((a) => a.gmail);
    const others = accounts.filter((a) => !a.gmail);
    const canCompose = accounts.some((a) => a.kind !== "web");
    const list = h(
        "div",
        {class: "side-scroll"},
        ...gmail.map(accountBlock),
        others.length ? h("div", {class: "side-sep", role: "separator"}, "Other mail") : null,
        ...others.map(accountBlock),
        accounts.length === 0 ? h("div", {class: "side-empty"}, "No accounts yet. Add a Gmail, IMAP, Yahoo or Tuta account to get started.") : null,
    );
    col.replaceChildren(
        h(
            "div",
            {class: "side-top"},
            h("button", {class: "btn primary compose-btn", disabled: !canCompose, title: platformKeys("Write a message (Ctrl+N)", state?.platform ?? ""), on: {click: () => void compose("new")}}, icon("compose"), "Write"),
        ),
        list,
        h("div", {class: "side-bottom"}, h("button", {class: "btn ghost", on: {click: () => settings.addAccount()}}, icon("plus"), "Add account")),
    );
    list.scrollTop = scroll;
};

const emptyTrash = async (accountId: string): Promise<void> => {
    try {
        if (await invoke<boolean>("mail:empty-trash", accountId)) {
            if (current?.accountId === accountId && current.folder === "trash") void loadList(false);
        }
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
    }
};

// ------------------------------------------------------------------ selection of account / folder / web

const selectWeb = async (id: string): Promise<void> => {
    current = {accountId: id, folder: null};
    clearDetail();
    $("mail").classList.add("web-mode");
    renderSidebar();
    updateTitle();
    await invoke("web:select", id);
    reportWebBounds();
};
settings.onWebsiteAdded = (id) => void selectWeb(id);

const selectFolder = async (accountId: string, folder: FolderId): Promise<void> => {
    if ($("mail").classList.contains("web-mode")) {
        $("mail").classList.remove("web-mode");
        void invoke("web:select", null);
    }
    // Inbox always opens on Primary, and every folder unfiltered.
    const same = current?.accountId === accountId && current.folder === folder && section === "primary" && filter === "all";
    section = "primary";
    filter = "all";
    current = {accountId, folder};
    if (!expanded().has(accountId)) setExpanded(accountId, true);
    if (!same) {
        query = "";
        items = [];
        nextCursor = null;
        gone.clear();
        checked.clear();
        selectedId = null;
        clearDetail();
    }
    renderSidebar();
    updateTitle();
    renderListShell();
    await loadList(false, same);
};

// ------------------------------------------------------------------ list

let searchTimer: ReturnType<typeof setTimeout> | null = null;

const renderListShell = (): void => {
    const acc = currentAccount();
    const col = $("col-list");
    if (!acc || !current?.folder) {
        col.replaceChildren(h("div", {class: "list-note"}, accounts.length ? "Choose a folder on the left." : ""));
        return;
    }
    const folder = current.folder;
    const search = h("input", {class: "text-input", type: "search", placeholder: `Search ${FOLDER_LABELS[folder]}`, "aria-label": "Search", value: query}) as HTMLInputElement;
    search.addEventListener("input", () => {
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            query = search.value.trim();
            renderBar();
            selectedId = null;
            checked.clear();
            clearDetail();
            void loadList(false);
        }, 400);
    });
    search.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && search.value) {
            search.value = "";
            search.dispatchEvent(new Event("input"));
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            ($("list-scroll") as HTMLElement | null)?.focus();
            moveSelection(1);
        }
    });
    const tools = h(
        "div",
        {class: "acct-row-tools"},
        folder === "trash" ? iconButton("deleteForever", "Empty Trash", () => void emptyTrash(acc.id)) : null,
        iconButton("reload", "Check for new mail", () => void loadList(false, true)),
    );
    col.replaceChildren(
        h(
            "div",
            {class: "list-head"},
            h("div", {class: "list-title"}, h("h1", null, FOLDER_LABELS[folder], h("span", {class: "sub"}, acc.email)), tools),
            h("div", {class: "search-row"}, h("div", {class: "search"}, icon("search"), search), h("button", {class: "btn ghost filter-btn", id: "filter-btn", "aria-haspopup": "menu", on: {click: filterMenu}})),
            h(
                "div",
                {class: "list-bar", id: "list-bar"},
                h("nav", {class: "sections", id: "sections", "aria-label": "Inbox sections", hidden: true}),
                h("div", {class: "bulk", id: "bulk", role: "toolbar", "aria-label": "Selected messages", hidden: true}),
                h("span", {class: "bar-sep", id: "bar-sep", "aria-hidden": "true", hidden: true}),
                h("input", {type: "checkbox", class: "select-all", id: "select-all", on: {click: toggleAll}}),
            ),
        ),
        h("div", {class: "list-scroll", id: "list-scroll", tabindex: "0", role: "listbox", "aria-label": "Messages", "aria-multiselectable": "true"}),
    );
    const scroller = $("list-scroll");
    scroller.addEventListener("scroll", () => {
        if (nextCursor && !listBusy && scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 300) void loadList(true);
    });
    scroller.addEventListener("keydown", onListKey);
    renderBar();
    renderFilter();
};

/** The button beside the search box. While a filter is on it says which one. */
const renderFilter = (): void => {
    const btn = $("filter-btn");
    if (!btn) return;
    const on = filter !== "all";
    btn.classList.toggle("on", on);
    btn.title = on ? `Showing: ${FILTER_LABELS[filter]}. Click to change.` : "Filter: all messages";
    btn.setAttribute("aria-label", btn.title);
    btn.replaceChildren(icon("filter"), ...(on ? [FILTER_LABELS[filter]] : []));
};

const filterMenu = (): void => {
    const r = $("filter-btn").getBoundingClientRect();
    const choices = FILTERS.filter((f) => f !== "starred" || current?.folder !== "starred");
    contextMenu(r.left, r.bottom + 4, choices.map((f) => ({label: FILTER_LABELS[f], checked: f === filter, run: () => void setFilter(f)})));
};

const setFilter = async (f: FilterId): Promise<void> => {
    if (f === filter) return;
    filter = f;
    items = [];
    nextCursor = null;
    gone.clear();
    checked.clear();
    selectedId = null;
    clearDetail();
    renderFilter();
    await loadList(false);
};

/**
 * The slim row under the search box: Gmail's sections (only those that hold mail), then "|" and the
 * select-all box. With two or more messages ticked, their actions take the sections' place.
 */
const renderBar = (): void => {
    const nav = $("sections");
    if (!nav) return;
    const bulk = $("bulk");
    const many = checked.size >= 2;
    const dots = current?.folder === "inbox" ? sections[current.accountId] : undefined;
    const shown = SECTIONS.filter((s) => s === "primary" || s === section || (dots && dots[s] !== undefined));
    nav.hidden = many || !dots || shown.length < 2;
    if (!nav.hidden) {
        nav.replaceChildren(
            ...shown.map((s) => {
                const fresh = s !== "primary" && s !== section && dots?.[s] === true;
                return h(
                    "button",
                    // A search covers the whole Inbox, so no section is marked meanwhile.
                    {class: "section", "aria-current": !query && s === section ? "true" : undefined, title: fresh ? `${SECTION_LABELS[s]}: new mail` : undefined, on: {click: () => void selectSection(s)}},
                    SECTION_LABELS[s],
                    fresh ? h("span", {class: "dot", "aria-label": "new mail"}) : null,
                );
            }),
        );
    }
    bulk.hidden = !many;
    if (many) {
        const ids = [...checked];
        const trash = current?.folder === "trash";
        const anyUnread = items.some((m) => m.unread && checked.has(m.id));
        bulk.replaceChildren(
            h("span", {class: "count"}, `${ids.length} selected`),
            ...(trash
                ? [iconButton("restore", "Restore to Inbox", () => void restore(ids)), iconButton("deleteForever", "Delete forever", () => void remove(ids))]
                : [
                      iconButton(anyUnread ? "markRead" : "markUnread", anyUnread ? "Mark as read" : "Mark as unread", () => void mark(ids, !anyUnread)),
                      iconButton("star", allStarred(ids) ? "Remove stars" : "Add stars", () => void star(ids, !allStarred(ids)), `m-star ${allStarred(ids) ? "on" : ""}`),
                      iconButton("trash", "Delete", () => void remove(ids), "m-del"),
                  ]),
            iconButton("close", "Clear selection", () => {
                checked.clear();
                renderItems();
            }),
        );
    }
    $("bar-sep").hidden = nav.hidden && bulk.hidden;
    const all = $<HTMLInputElement>("select-all");
    const ticked = items.filter((m) => checked.has(m.id)).length;
    all.checked = items.length > 0 && ticked === items.length;
    all.indeterminate = ticked > 0 && ticked < items.length;
    all.disabled = items.length === 0;
    all.title = all.checked ? "Clear selection" : `Select all ${items.length} messages shown${nextCursor ? " (scroll down to load more first)" : ""}`;
    all.setAttribute("aria-label", all.title);
};

const toggleAll = (): void => {
    const every = items.length > 0 && items.every((m) => checked.has(m.id));
    checked.clear();
    if (!every) for (const m of items) checked.add(m.id);
    renderItems();
};

/** A tick box on a row: adds or removes that message; with Shift, everything from the last one ticked. */
const tick = (m: MessageSummary, e: MouseEvent): void => {
    const on = (e.target as HTMLInputElement).checked;
    const a = e.shiftKey && anchorId ? items.findIndex((x) => x.id === anchorId) : -1;
    const b = items.findIndex((x) => x.id === m.id);
    if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) on ? checked.add(items[i]!.id) : checked.delete(items[i]!.id);
    else if (on) checked.add(m.id);
    else checked.delete(m.id);
    anchorId = m.id;
    renderItems();
};

const selectSection = async (s: SectionId): Promise<void> => {
    if (s === section && !query) return void loadList(false, true);
    section = s;
    query = "";
    items = [];
    nextCursor = null;
    gone.clear();
    checked.clear();
    selectedId = null;
    clearDetail();
    renderListShell();
    await loadList(false);
};

const loadList = async (more: boolean, quiet = false): Promise<void> => {
    const cur = current;
    if (!cur?.folder) return;
    const folder = cur.folder;
    const part = folder === "inbox" ? section : null;
    const token = ++listToken;
    listBusy = true;
    listError = null;
    const open = quiet && filter !== "all" ? items.find((m) => m.id === selectedId) : undefined;
    if (!more && !quiet && filter !== "all") {
        if (!items.length) renderItems();
    } else if (!more && !quiet && !query) {
        // Show the encrypted header cache instantly while the server answers.
        const cached = await invoke<ListPage | null>("mail:list", cur.accountId, folder, null, "", true, part).catch(() => null);
        if (token !== listToken) return;
        if (cached && cached.items.length) {
            items = cached.items.filter((m) => !gone.has(m.id));
            nextCursor = null;
            listFromCache = true;
            renderItems();
        } else if (!items.length) {
            renderItems();
        }
    }
    root.dataset["loading"] = "true";
    try {
        const page = await invoke<ListPage>("mail:list", cur.accountId, folder, more ? nextCursor : null, query, false, part, filter);
        if (token !== listToken) return;
        const fresh = page.items.filter((m) => !gone.has(m.id));
        items = more ? [...items, ...fresh.filter((m) => !items.some((x) => x.id === m.id))] : fresh;
        // Reading a message takes it out of "Unread": leave it in the list while it is open.
        if (open && !items.some((m) => m.id === open.id)) {
            const at = items.findIndex((m) => m.date < open.date);
            items.splice(at < 0 ? items.length : at, 0, open);
        }
        nextCursor = page.next;
        listFromCache = false;
        for (const id of [...checked]) if (!items.some((m) => m.id === id)) checked.delete(id);
        if (selectedId && !items.some((m) => m.id === selectedId)) {
            selectedId = null;
            clearDetail();
        }
    } catch (e) {
        if (token !== listToken) return;
        listError = errorText(e);
    } finally {
        if (token === listToken) {
            listBusy = false;
            root.dataset["loading"] = "false";
            renderItems();
        }
    }
};

const senderLabel = (m: MessageSummary): string => {
    if (m.folder === "sent" || m.folder === "drafts") {
        const to = m.to.map(displayName).filter(Boolean).join(", ");
        return to ? `To: ${to}` : "(no recipients)";
    }
    return displayName(m.from[0]) || "(unknown sender)";
};

const renderItems = (): void => {
    const scroller = $("list-scroll");
    if (!scroller) return;
    const actual = prefs?.reading.actualDates ?? false;
    const rows: Node[] = items.map((m) => {
        const row = h(
            "div",
            {
                class: `msg ${m.unread ? "unread" : ""} ${checked.has(m.id) ? "checked" : ""}`,
                role: "option",
                "aria-selected": String(m.id === selectedId),
                "data-id": m.id,
                title: m.subject,
                on: {
                    click: (e) => onRowClick(m, e as MouseEvent),
                    dblclick: (e) => {
                        if (!(e.target as Element).closest(".m-acts")) openInWindow(m);
                    },
                    contextmenu: (e) => {
                        e.preventDefault();
                        if (!checked.has(m.id)) {
                            checked.clear();
                            selectedId !== m.id && void select(m.id);
                        }
                        const me = e as MouseEvent;
                        messageMenu(m, me.clientX, me.clientY);
                    },
                },
            },
            h("div", {class: "m-from"}, senderLabel(m)),
            h("div", {class: "m-date"}, m.hasAttachments ? icon("paperclip") : null, listDate(m.date, actual)),
            h("div", {class: "m-subject"}, m.subject || "(no subject)"),
            h(
                "div",
                {class: "m-acts", on: {click: (e) => e.stopPropagation()}},
                h("input", {type: "checkbox", class: "m-check", checked: checked.has(m.id), title: "Select", "aria-label": `Select: ${m.subject || "(no subject)"}`, on: {click: (e) => tick(m, e as MouseEvent)}}),
                ...(m.folder === "trash"
                    ? [iconButton("restore", "Restore to Inbox", () => void restore([m.id]), "m-restore"), iconButton("deleteForever", "Delete forever", () => void remove([m.id]), "m-del")]
                    : [
                          m.folder !== "drafts" ? iconButton(m.unread ? "markRead" : "markUnread", m.unread ? "Mark as read (U)" : "Mark as unread (U)", () => void mark([m.id], !m.unread), "m-read") : null,
                          iconButton("star", m.starred ? "Remove star (S)" : "Add star (S)", () => void star([m.id], !m.starred), `m-star ${m.starred ? "on" : ""}`),
                          iconButton("trash", "Delete", () => void remove([m.id]), "m-del"),
                      ]),
            ),
            m.snippet ? h("div", {class: "m-snippet"}, m.snippet) : null,
        );
        return row;
    });
    if (!items.length) {
        if (listBusy) rows.push(h("div", {class: "list-note"}, "Loading…"));
        else if (listError) rows.push(h("div", {class: "list-note"}, h("div", null, listError), h("button", {class: "btn", on: {click: () => void loadList(false)}}, "Try again")));
        else rows.push(h("div", {class: "list-note"}, query ? "No messages match your search." : filter !== "all" ? `No ${FILTER_LABELS[filter].toLowerCase()} messages here.` : `${current?.folder === "inbox" && section !== "primary" ? SECTION_LABELS[section] : current?.folder ? FOLDER_LABELS[current.folder] : "This folder"} is empty.`));
    } else if (listError) {
        rows.push(h("div", {class: "list-more"}, listError));
    } else if (listBusy && (nextCursor || listFromCache)) {
        rows.push(h("div", {class: "list-more"}, listFromCache ? "Updating…" : "Loading more…"));
    }
    scroller.replaceChildren(...rows);
    renderBar();
};

const onRowClick = (m: MessageSummary, e: MouseEvent): void => {
    if (e.ctrlKey || e.metaKey) {
        if (checked.size === 0 && selectedId) checked.add(selectedId);
        if (checked.has(m.id)) checked.delete(m.id);
        else checked.add(m.id);
        anchorId = m.id;
        renderItems();
        return;
    }
    if (e.shiftKey && (anchorId ?? selectedId)) {
        const a = items.findIndex((x) => x.id === (anchorId ?? selectedId));
        const b = items.findIndex((x) => x.id === m.id);
        if (a >= 0 && b >= 0) {
            checked.clear();
            for (let i = Math.min(a, b); i <= Math.max(a, b); i++) checked.add(items[i]!.id);
            renderItems();
            return;
        }
    }
    checked.clear();
    anchorId = m.id;
    void select(m.id);
};

const select = async (id: string): Promise<void> => {
    selectedId = id;
    renderItems();
    $("list-scroll")?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({block: "nearest"});
    await openDetail(id, false);
};

const moveSelection = (delta: number): void => {
    if (!items.length) return;
    const i = items.findIndex((m) => m.id === selectedId);
    const next = items[Math.min(items.length - 1, Math.max(0, i < 0 ? 0 : i + delta))];
    if (next && next.id !== selectedId) {
        checked.clear();
        anchorId = next.id;
        void select(next.id);
    }
};

const targetIds = (): string[] => (checked.size ? [...checked] : selectedId ? [selectedId] : []);

const onListKey = (e: KeyboardEvent): void => {
    const sel = items.find((m) => m.id === selectedId);
    if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        moveSelection(1);
    } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        moveSelection(-1);
    } else if (e.key === "Enter" && sel) {
        openInWindow(sel);
    } else if (e.key === "Delete" || e.key === "Backspace") {
        const ids = targetIds();
        if (ids.length) void remove(ids, e.shiftKey);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        for (const m of items) checked.add(m.id);
        renderItems();
    } else if (sel && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "r") void compose("reply", sel.id);
        else if (e.key === "a") void compose("reply-all", sel.id);
        else if (e.key === "f") void compose("forward", sel.id);
        else if (e.key === "u") void mark([sel.id], !sel.unread);
        else if (e.key === "s" && sel.folder !== "trash") void star(targetIds(), !allStarred(targetIds()));
    }
};

const messageMenu = (m: MessageSummary, x: number, y: number): void => {
    const ids = checked.size ? [...checked] : [m.id];
    const many = ids.length > 1;
    const trash = m.folder === "trash";
    const drafts = m.folder === "drafts";
    contextMenu(x, y, [
        ...(!many
            ? [
                  drafts ? {label: "Edit draft", run: () => void compose("draft", m.id)} : {label: "Open in a window", run: () => openInWindow(m)},
                  "sep" as const,
                  {label: "Reply", run: () => void compose("reply", m.id)},
                  {label: "Reply all", run: () => void compose("reply-all", m.id)},
                  {label: "Forward", run: () => void compose("forward", m.id)},
                  "sep" as const,
              ]
            : []),
        {label: "Mark as read", run: () => void mark(ids, false)},
        {label: "Mark as unread", run: () => void mark(ids, true)},
        ...(!trash ? [{label: `${allStarred(ids) ? "Remove" : "Add"} star${many ? "s" : ""}`, run: () => void star(ids, !allStarred(ids))}] : []),
        "sep",
        ...(trash ? [{label: "Restore to Inbox", run: () => void restore(ids)}] : []),
        trash ? {label: "Delete forever…", danger: true, run: () => void remove(ids)} : {label: "Delete", danger: true, run: () => void remove(ids)},
        ...(!trash ? [{label: "Delete forever…", danger: true, run: () => void remove(ids, true)}] : []),
    ]);
};

// ------------------------------------------------------------------ actions

const compose = async (mode: "new" | "reply" | "reply-all" | "forward" | "draft", id?: string): Promise<void> => {
    const acc = currentAccount();
    const accountId = acc && acc.kind !== "web" ? acc.id : null;
    try {
        await invoke("window:compose", mode, accountId, current?.folder ?? null, id ?? null);
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
    }
};

const openInWindow = (m: MessageSummary): void => {
    if (m.folder === "drafts") void compose("draft", m.id);
    else void invoke("window:open-message", m.accountId, m.folder, m.id);
};

const mark = async (ids: string[], unread: boolean): Promise<void> => {
    if (!current?.folder || !ids.length) return;
    for (const m of items) if (ids.includes(m.id)) m.unread = unread;
    if (detail && ids.includes(detail.id)) detail.unread = unread;
    renderItems();
    try {
        await invoke("mail:mark", current.accountId, current.folder, ids, unread);
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
        void loadList(false, true);
    }
};

const allStarred = (ids: string[]): boolean => items.every((m) => m.starred || !ids.includes(m.id));

const star = async (ids: string[], on: boolean): Promise<void> => {
    const cur = current;
    if (!cur?.folder || !ids.length) return;
    for (const m of items) if (ids.includes(m.id)) m.starred = on;
    // In the Starred folder a message without its star is gone; under a filter it stays until the next refresh.
    if (cur.folder === "starred" && !on) dropFromList(ids);
    else renderItems();
    try {
        await invoke("mail:star", cur.accountId, cur.folder, ids, on);
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
        void loadList(false, true);
    }
};

const dropFromList = (ids: string[]): void => {
    const idx = items.findIndex((m) => m.id === selectedId);
    items = items.filter((m) => !ids.includes(m.id));
    for (const id of ids) {
        checked.delete(id);
        gone.add(id);
    }
    topUpSoon();
    if (selectedId && ids.includes(selectedId)) {
        const next = items[Math.min(idx, items.length - 1)];
        selectedId = null;
        clearDetail();
        if (next) void select(next.id);
    }
    renderItems();
};

/**
 * After messages leave the list, fetch it again once: when the removing stops for a few seconds, or
 * at once when only a few rows are left. Not after every single delete.
 */
const topUpSoon = (): void => {
    if (topUpTimer) clearTimeout(topUpTimer);
    const cur = current;
    topUpTimer = setTimeout(
        () => {
            topUpTimer = null;
            if (current === cur && !listBusy) void loadList(false, true);
        },
        items.length < TOP_UP_BELOW ? 300 : TOP_UP_PAUSE_MS,
    );
};

const remove = async (ids: string[], forever = false): Promise<void> => {
    const cur = current;
    if (!cur?.folder || !ids.length) return;
    try {
        if (cur.folder === "trash" || forever) {
            if (await invoke<boolean>("mail:delete-forever", cur.accountId, cur.folder, ids)) dropFromList(ids);
        } else {
            dropFromList(ids);
            await invoke("mail:trash", cur.accountId, cur.folder, ids);
        }
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
        void loadList(false, true);
    }
};

const restore = async (ids: string[]): Promise<void> => {
    const cur = current;
    if (!cur || !ids.length) return;
    dropFromList(ids);
    try {
        await invoke("mail:restore", cur.accountId, ids);
        toast({kind: "success", message: ids.length === 1 ? "Message restored to Inbox." : `${ids.length} messages restored to Inbox.`});
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
        void loadList(false, true);
    }
};

// ------------------------------------------------------------------ reader

const clearDetail = (): void => {
    detail = null;
    detailToken++;
    if (readTimer) clearTimeout(readTimer);
    readTimer = null;
    renderReaderEmpty();
};

const renderReaderEmpty = (text = "Select a message to read it here. Double-click to open it in its own window."): void => {
    const art = h("div");
    setIcon(art, "inbox");
    $("col-reader").replaceChildren(h("div", {class: "reader-empty"}, h("div", null, art, h("div", null, text))));
};

const openDetail = async (id: string, images: boolean, keepScroll = false): Promise<void> => {
    const cur = current;
    if (!cur?.folder) return;
    const token = ++detailToken;
    if (readTimer) clearTimeout(readTimer);
    if (!keepScroll) $("col-reader").replaceChildren(h("div", {class: "reader-loading"}, "Loading message…"));
    try {
        const d = await invoke<MessageDetail>("mail:open", cur.accountId, cur.folder, id, images);
        if (token !== detailToken) return;
        detail = d;
        renderDetail(d);
        scheduleRead(d);
    } catch (e) {
        if (token !== detailToken) return;
        detail = null;
        $("col-reader").replaceChildren(
            h("div", {class: "reader-empty"}, h("div", null, h("div", null, errorText(e)), h("button", {class: "btn", style: {"margin-top": "12px"}, on: {click: () => void openDetail(id, images)}}, "Try again"))),
        );
    }
};

const scheduleRead = (d: MessageDetail): void => {
    const after = prefs?.reading.markReadAfter ?? 1;
    const item = items.find((m) => m.id === d.id);
    if (after < 0 || !(item?.unread ?? d.unread)) return;
    readTimer = setTimeout(() => {
        if (detail?.id === d.id) void mark([d.id], false);
    }, after * 1000);
};

const addrLine = (label: string, list: Array<{name: string; address: string}>): Node[] =>
    list.length
        ? [
              h("span", {class: "k"}, label),
              h(
                  "span",
                  {class: "v"},
                  ...list.flatMap((a, i) => [i ? ", " : "", a.name ? h("span", null, a.name, " ", h("span", {class: "addr"}, `<${a.address}>`)) : h("span", null, a.address)]),
              ),
          ]
        : [];

const renderDetail = (d: MessageDetail): void => {
    const trash = d.folder === "trash";
    const drafts = d.folder === "drafts";
    const sender = d.from[0];
    const bar = h(
        "div",
        {class: "reader-bar"},
        drafts ? h("button", {class: "btn", on: {click: () => void compose("draft", d.id)}}, icon("compose"), "Edit draft") : null,
        !drafts ? iconButton("reply", "Reply (R)", () => void compose("reply", d.id)) : null,
        !drafts ? iconButton("replyAll", "Reply all (A)", () => void compose("reply-all", d.id)) : null,
        !drafts ? iconButton("forward", "Forward (F)", () => void compose("forward", d.id)) : null,
        h("span", {class: "spacer"}),
        iconButton(d.unread ? "markRead" : "markUnread", d.unread ? "Mark as read" : "Mark as unread (U)", () => {
            void mark([d.id], !d.unread).then(() => renderDetail(d));
        }),
        trash ? iconButton("restore", "Restore to Inbox", () => void restore([d.id])) : null,
        iconButton(trash ? "deleteForever" : "trash", trash ? "Delete forever" : "Delete (Del)", () => void remove([d.id])),
        !drafts ? iconButton("external", "Open in a window (Enter)", () => void invoke("window:open-message", d.accountId, d.folder, d.id)) : null,
    );
    const meta = h(
        "div",
        {class: "reader-meta"},
        h("span", {class: "k"}, "From"),
        h("span", {class: "v from"}, sender ? h("span", null, h("span", {class: "from-name"}, sender.name || sender.address), sender.name ? h("span", {class: "addr"}, ` <${sender.address}>`) : null) : "(unknown sender)"),
        h("span", {class: "date", title: fullDate(d.date)}, fullDate(d.date)),
        ...addrLine("To", d.to),
        ...addrLine("Cc", d.cc),
        ...addrLine("Bcc", d.bcc),
    );
    const banner =
        d.blockedImages > 0 && !d.imagesShown
            ? h(
                  "div",
                  {class: "images-banner"},
                  icon("image"),
                  h("span", null, `${d.blockedImages} linked picture${d.blockedImages === 1 ? "" : "s"} blocked for your privacy.`),
                  h("button", {class: "btn", on: {click: () => void openDetail(d.id, true, true)}}, "Show pictures"),
                  sender
                      ? h(
                            "button",
                            {
                                class: "btn ghost",
                                title: `Always show pictures from ${sender.address}`,
                                on: {
                                    click: () =>
                                        void invoke("mail:trust-sender", sender.address).then(async () => {
                                            prefs = await invoke<Prefs>("prefs:get");
                                            void openDetail(d.id, true, true);
                                        }),
                                },
                            },
                            "Always for this sender",
                        )
                      : null,
                  iconButton("settings", "Picture settings", () => void action("open-settings").then(() => settings.showSection("reading"))),
              )
            : null;
    const atts = d.attachments.filter((a) => !a.inline || !/^image\//.test(a.mime));
    const attachments = atts.length
        ? h(
              "div",
              {class: "attachments"},
              ...atts.map((a) =>
                  h(
                      "div",
                      {class: "att", title: `${a.name} (${formatBytes(a.size)})\nClick to preview`},
                      icon("file"),
                      h(
                          "button",
                          {class: "a-name btn ghost", style: {height: "24px", padding: "0", "font-size": "inherit", "font-weight": "500"}, on: {click: () => void openAttachment(d, a.index)}},
                          a.name,
                      ),
                      h("span", {class: "a-size"}, formatBytes(a.size)),
                      iconButton("download", "Save", () => void invoke("mail:save-attachment", d.accountId, d.folder, d.id, a.index).catch((e) => toast({kind: "error", message: errorText(e)}))),
                  ),
              ),
          )
        : null;
    const frame = h("iframe", {class: "body-frame", title: "Message body", sandbox: "allow-popups allow-popups-to-escape-sandbox", referrerpolicy: "no-referrer", src: d.bodyUrl}) as HTMLIFrameElement;
    $("col-reader").replaceChildren(
        bar,
        h("div", {class: "reader-scroll"}, h("div", {class: "reader-head"}, h("h2", {class: "reader-subject"}, d.subject || "(no subject)"), meta), banner, attachments, frame),
    );
};

/** Box in the preview column over which the main process draws the attachment viewer. */
let attHost: HTMLElement | null = null;
const reportAttBounds = (): void => {
    if (!attHost) return;
    if (!attHost.isConnected) {
        // Another message, folder or account replaced it: release the attachment.
        attHost = null;
        attObserver.disconnect();
        void invoke("attachment:close");
        return;
    }
    const r = attHost.getBoundingClientRect();
    void invoke("attachment:bounds", r.width ? {x: r.left, y: r.top, width: r.width, height: r.height} : null);
};
const attObserver = new ResizeObserver(reportAttBounds);
window.addEventListener("resize", reportAttBounds);

const showInline = async (d: MessageDetail, index: number): Promise<void> => {
    const host = h("div", {class: "att-host", "aria-label": "Attachment"});
    $("col-reader").replaceChildren(
        h(
            "div",
            {class: "reader-bar"},
            h("button", {class: "btn ghost att-back", title: "Back to the message (Esc)", on: {click: () => renderDetail(d)}}, icon("chevronLeft"), "Back to message"),
            h("span", {class: "spacer"}),
            iconButton("external", "Open in a window", () => {
                renderDetail(d);
                void openAttachment(d, index, true);
            }),
        ),
        host,
    );
    attObserver.disconnect();
    attHost = host;
    const opened = invoke("mail:attachment", d.accountId, d.folder, d.id, index, true);
    attObserver.observe(host);
    await opened;
};

const openAttachment = async (d: MessageDetail, index: number, ownWindow = false): Promise<void> => {
    try {
        if (!ownWindow && prefs?.reading.attachmentView === "inline") return await showInline(d, index);
        await invoke("mail:attachment", d.accountId, d.folder, d.id, index);
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
    }
};

// ------------------------------------------------------------------ web host (Tuta, Yahoo)

let boundsFrame = 0;
const reportWebBounds = (): void => {
    if (boundsFrame) return;
    boundsFrame = requestAnimationFrame(() => {
        boundsFrame = 0;
        const host = $("web-host");
        if (!$("mail").classList.contains("web-mode") || $("mail").hidden) return void invoke("web:bounds", null);
        const r = host.getBoundingClientRect();
        void invoke("web:bounds", {x: r.left, y: r.top, width: r.width, height: r.height});
    });
};
new ResizeObserver(reportWebBounds).observe($("web-host"));
window.addEventListener("resize", reportWebBounds);

// ------------------------------------------------------------------ data from main

const applyCounts = (p: {counts: Record<string, AllFolderCounts>; sections: Record<string, SectionDots>; web: Record<string, number>}): void => {
    counts = p.counts ?? {};
    sections = p.sections ?? {};
    webUnread = p.web ?? {};
    renderBar();
    renderSidebar();
    updateTitle();
    renderBadge(totalUnread());
};

const applyAccounts = (list: AccountInfo[]): void => {
    accounts = list;
    if (current && !account(current.accountId)) {
        current = null;
        items = [];
        $("mail").classList.remove("web-mode");
        void invoke("web:select", null);
        clearDetail();
        renderListShell();
    }
    if (!current) {
        const first = accounts[0];
        if (first) {
            if (first.kind === "web") void selectWeb(first.id);
            else void selectFolder(first.id, "inbox");
        } else {
            renderListShell();
            renderReaderEmpty("Add an account in Settings to start reading mail.");
        }
    }
    renderSidebar();
    updateTitle();
    renderBadge(totalUnread());
};

const onChanged = (e: ChangedEvent): void => {
    if (!current?.folder || current.accountId !== e.accountId) return;
    if (e.folder && e.folder !== current.folder) return;
    // Marked, starred or removed (here or in a message window): change just those rows.
    if (e.updated) {
        const u = e.updated;
        for (const m of items) {
            if (!u.ids.includes(m.id)) continue;
            if (u.unread !== undefined) m.unread = u.unread;
            if (u.starred !== undefined) m.starred = u.starred;
        }
        if (detail && u.ids.includes(detail.id) && u.unread !== undefined) detail.unread = u.unread;
        return renderItems();
    }
    if (e.removed) {
        const here = e.removed.filter((id) => items.some((m) => m.id === id));
        if (here.length) dropFromList(here);
        return;
    }
    if (query) return;
    void loadList(false, true);
};

// ------------------------------------------------------------------ wiring

const b = bridge();
b.on("shell:theme", (p) => {
    applyTheme(p as ShellTheme);
    if (state?.settingsOpen) void settings.refresh();
});
b.on("shell:state", (p) => applyState(p as ShellState));
b.on("shell:toast", (p) => toast(p as ShellToast));
b.on("mail:accounts", (p) => {
    applyAccounts(p as AccountInfo[]);
    if (state?.settingsOpen) void settings.refresh();
});
b.on("mail:counts", (p) => applyCounts(p as Parameters<typeof applyCounts>[0]));
b.on("mail:changed", (p) => onChanged(p as ChangedEvent));
b.on("attachment:closed", () => {
    if (attHost?.isConnected && detail) renderDetail(detail);
});
b.on("mail:select", (p) => {
    const r = p as SelectRequest;
    if (account(r.accountId)) void selectFolder(r.accountId, r.folder);
});

showLinkHints(() => ($("mail").hidden || $("mail").classList.contains("web-mode") ? null : $("col-reader")));

document.addEventListener("keydown", (e) => {
    if (e.key === "F5") {
        e.preventDefault();
        reloadCurrent();
    }
});

settings.onAccountsChanged = () => void invoke<AccountInfo[]>("accounts:list").then(applyAccounts);

void (async () => {
    void invoke("attachment:close"); // left over if this page was reloaded
    prefs = await invoke<Prefs>("prefs:get");
    applyWidths();
    renderReaderEmpty();
    const [list, c] = await Promise.all([invoke<AccountInfo[]>("accounts:list"), invoke<Parameters<typeof applyCounts>[0]>("mail:counts")]);
    counts = c.counts ?? {};
    sections = c.sections ?? {};
    webUnread = c.web ?? {};
    applyAccounts(list);
})();
