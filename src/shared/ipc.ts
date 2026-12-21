/**
 * IPC contract between the trusted app pages (cstation://app) and the main process.
 * Message bodies (cstation://mail), attachment viewers and website accounts have no
 * access to this bridge.
 *
 * Keep in sync with the allow-list in src/preload/shell.ts (sandboxed preloads
 * cannot import local modules; a unit test keeps them in sync).
 */

export const INVOKE_CHANNELS = [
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
] as const;
export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];

export const EVENT_CHANNELS = ["shell:state", "shell:theme", "shell:toast", "mail:accounts", "mail:counts", "mail:changed", "mail:select", "web:unread", "compose:command", "attachment:closed", "link:hover"] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

export const APP_ACTIONS = [
    "open-settings",
    "close-settings",
    "toggle-theme-mode",
    "choose-download-folder",
    "open-download-folder",
    "open-data-folder",
    "reset-app-data",
    "zoom-in",
    "zoom-out",
    "zoom-reset",
    "show-last-download",
    "check-updates",
    "install-update",
    "open-google-console",
    "quit",
] as const;
export type AppAction = (typeof APP_ACTIONS)[number];

export const STORAGE_CLEAR_KINDS = ["cache", "headers", "web", "previews", "logs"] as const;
export type StorageClearKind = (typeof STORAGE_CLEAR_KINDS)[number];

export type SettingsSection = "accounts" | "appearance" | "reading" | "notifications" | "window" | "downloads" | "storage" | "privacy" | "about";

export interface ShellState {
    settingsOpen: boolean;
    /** Page to show when settings open; null = last used. */
    settingsSection: SettingsSection | null;
    storageWarning: string | null;
    online: boolean;
    platform: string;
    integratedTitleBar: boolean;
}

export interface ShellTheme {
    mode: "light" | "dark";
    themeId: string;
    vars: Record<string, string>;
    reduceMotion: boolean;
    density: "compact" | "comfortable" | "spacious";
    selectionStyle: "tint" | "fill" | "outline";
    unreadStyle: "bold" | "accent" | "tint";
    readStyle: "muted" | "plain";
}

export interface ShellToast {
    kind: "info" | "success" | "warning" | "error";
    message: string;
    action?: AppAction;
    actionLabel?: string;
}

/** Ask the main window to show a folder (e.g. after clicking a notification). */
export interface SelectRequest {
    accountId: string;
    folder: "inbox" | "sent" | "drafts" | "starred" | "trash";
}

/** A folder's contents changed; lists showing it should refresh. */
export interface ChangedEvent {
    accountId: string;
    folder: "inbox" | "sent" | "drafts" | "starred" | "trash" | null;
    /** These messages left the folder: drop them from the list without reloading it. */
    removed?: string[];
    /** These messages were marked or starred: change them in the list without reloading it. */
    updated?: {ids: string[]; unread?: boolean; starred?: boolean};
}

export interface StorageBreakdown {
    headerCache: number;
    webAccounts: number;
    engineCache: number;
    siteData: number;
    previewTemp: number;
    logs: number;
    settings: number;
    other: number;
}

export interface StorageReport {
    measuredAt: number;
    dataDir: string;
    total: number;
    breakdown: StorageBreakdown;
    allowanceBytes: number;
    headerCacheBudgetBytes: number;
    installSize: number;
    installDir: string;
    overAllowance: boolean;
    /** Messages and attachments held in memory right now (never on disk). */
    memory: {messages: number; bytes: number; openViewers: number};
    /** Credentials are encrypted by the operating system's key store. */
    encryption: "os" | "unavailable";
}

export interface AppInfo {
    name: string;
    version: string;
    electron: string;
    chrome: string;
    platform: string;
    arch: string;
    dataDir: string;
    installDir: string;
    portable: boolean;
    packaged: boolean;
    canInstallUpdate: boolean;
    encryption: "os" | "unavailable";
}

export type ShortcutKind = "desktop" | "launcher";

export interface ShortcutStatus {
    desktop: boolean;
    launcher: boolean;
    launcherManagedBySystem: boolean;
    canManage: boolean;
    platform: string;
}

export interface ImapSettings {
    imapHost: string;
    imapPort: number;
    imapSecurity: "tls" | "starttls";
    smtpHost: string;
    smtpPort: number;
    smtpSecurity: "tls" | "starttls";
    username: string;
    /** Store a copy of sent messages in the Sent folder (off for servers that do it themselves). */
    saveSent: boolean;
    /** Optional manual folder names; empty = detect automatically. */
    folders: {sent: string; drafts: string; trash: string};
}

export interface ImapPreset {
    id: string;
    name: string;
    /** Domains this preset applies to. */
    domains: string[];
    settings: Omit<ImapSettings, "username" | "folders">;
    /** What to do, shown as numbered steps; the first one gets the openUrl button. */
    steps: string[];
    /** Page where the first step is done, if it has a fixed address. */
    openUrl: string;
    openLabel: string;
    helpUrl: string;
}

export interface AddImapRequest {
    email: string;
    name: string;
    password: string;
    settings: ImapSettings;
}

export interface GoogleClientInfo {
    configured: boolean;
    clientId: string;
}

export interface WebViewBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}
