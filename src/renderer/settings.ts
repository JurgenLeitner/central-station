/** Settings panel (shown in place of the mail columns). */

import type {AddImapRequest, AppInfo, GoogleClientInfo, ImapPreset, ImapSettings, SettingsSection, ShortcutKind, ShortcutStatus, StorageClearKind, StorageReport} from "../shared/ipc.js";
import {isEmail, type AccountInfo} from "../shared/mail.js";
import {HEADER_CACHE_PRESETS_MB, STORAGE_ALLOWANCE_PRESETS_MB, SYNC_INTERVALS, type Prefs} from "../shared/prefs.js";
import {ACCENT_PRESETS, THEMES, THEME_IDS, type ThemeId} from "../shared/themes.js";
import {platformKeys} from "../shared/keys.js";
import {action, errorText, formatBytes, h, icon, invoke, modal, promptText} from "./dom.js";
import type {IconName} from "./icons.js";

const REPO_URL = "https://github.com/JurgenLeitner/central-station";
const GOOGLE_GUIDE_URL = `${REPO_URL}/blob/main/docs/GOOGLE_SETUP.md#advanced-google-sign-in`;
const APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords";

const SECTIONS: Array<{id: SettingsSection; label: string; icon: IconName}> = [
    {id: "accounts", label: "Accounts", icon: "user"},
    {id: "appearance", label: "Appearance", icon: "palette"},
    {id: "reading", label: "Reading", icon: "layout"},
    {id: "notifications", label: "Notifications", icon: "bell"},
    {id: "window", label: "Window & startup", icon: "window"},
    {id: "downloads", label: "Attachments", icon: "paperclip"},
    {id: "storage", label: "Storage", icon: "database"},
    {id: "privacy", label: "Privacy & security", icon: "shield"},
    {id: "about", label: "About & updates", icon: "info"},
];

const ACCOUNT_COLOURS = ["", "#d9534f", "#e8833a", "#d4a017", "#3c9a5f", "#2f8fa3", "#3b6fd8", "#7a5af0", "#c0569e", "#7d7d7d"];

type DeepPartial<T> = {[K in keyof T]?: T[K] extends Array<unknown> ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K]};

export class SettingsPanel {
    private prefs!: Prefs;
    private info!: AppInfo;
    private section: SettingsSection = "accounts";
    private systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    private storageReport: StorageReport | null = null;
    private storageBusy = false;
    private shortcuts: ShortcutStatus | null = null;
    private shortcutError: string | null = null;
    private accounts: AccountInfo[] = [];
    private google: GoogleClientInfo = {configured: false, clientId: ""};
    private presets: ImapPreset[] = [];
    /** Called after an account was added so the mail view can select it. */
    onAccountsChanged: (() => void) | null = null;

    constructor(
        private readonly nav: HTMLElement,
        private readonly body: HTMLElement,
    ) {
        window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
            this.systemDark = e.matches;
        });
    }

    private async load(): Promise<void> {
        [this.prefs, this.info, this.accounts, this.google] = await Promise.all([
            invoke<Prefs>("prefs:get"),
            invoke<AppInfo>("app:info"),
            invoke<AccountInfo[]>("accounts:list"),
            invoke<GoogleClientInfo>("google:get-client"),
        ]);
    }

    async open(section?: SettingsSection): Promise<void> {
        await this.load();
        if (section) this.section = section;
        this.renderNav();
        this.renderPage();
        this.body.focus();
    }

    async refresh(): Promise<void> {
        if (!this.prefs) return;
        await this.load();
        this.renderPage(true);
    }

    showSection(section: SettingsSection): void {
        this.section = section;
        if (!this.prefs) return void this.open(section);
        this.renderNav();
        this.renderPage();
    }

    private async set(patch: DeepPartial<Prefs>): Promise<void> {
        this.prefs = await invoke<Prefs>("prefs:set", patch);
        this.renderPage(true);
    }

    // ------------------------------------------------------------------ chrome

    private renderNav(): void {
        this.nav.replaceChildren(
            h("h2", null, "Settings"),
            ...SECTIONS.map((s) =>
                h("button", {class: "nav-item", "aria-current": s.id === this.section ? "page" : undefined, on: {click: () => this.showSection(s.id)}}, icon(s.icon), h("span", null, s.label)),
            ),
            h("div", {class: "nav-spacer"}),
            h("button", {class: "btn nav-close", on: {click: () => void action("close-settings")}}, icon("close"), h("span", null, "Back to mail")),
        );
    }

    private renderPage(preserve = false): void {
        if (!this.prefs) return;
        const scroll = this.body.scrollTop;
        const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.["key"];
        const page = h("div", {class: "settings-page"});
        if (preserve) page.style.animation = "none";
        const builders: Record<SettingsSection, () => Node[]> = {
            accounts: () => this.accountsPage(),
            appearance: () => this.appearance(),
            reading: () => this.reading(),
            notifications: () => this.notifications(),
            window: () => this.windowPage(),
            downloads: () => this.downloads(),
            storage: () => this.storage(),
            privacy: () => this.privacy(),
            about: () => this.about(),
        };
        page.append(...builders[this.section]());
        this.body.replaceChildren(page);
        if (preserve) {
            this.body.scrollTop = scroll;
            if (focusedKey) (this.body.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`) as HTMLElement | null)?.focus();
        } else {
            this.body.scrollTop = 0;
        }
    }

    // ------------------------------------------------------------------ primitives

    private header(title: string, lede: string): Node[] {
        return [h("h1", {class: "page-title"}, title), h("p", {class: "page-lede"}, lede)];
    }

    private group(title: string | null, ...rows: Node[]): HTMLElement {
        return h("section", {class: "group"}, title ? h("h3", {class: "group-title"}, title) : null, h("div", {class: "card"}, ...rows));
    }

    private row(label: string, desc: string | null, control: Node | null, extraClass = ""): HTMLElement {
        return h(
            "div",
            {class: `row ${extraClass}`.trim()},
            h("div", {class: "row-text"}, h("div", {class: "row-label"}, label), desc ? h("div", {class: "row-desc"}, desc) : null),
            control ? h("div", {class: "row-control"}, control) : null,
        );
    }

    private toggle(key: string, checked: boolean, onChange: (v: boolean) => void, disabled = false): HTMLElement {
        const input = h("input", {type: "checkbox", role: "switch", "data-key": key, checked, disabled}) as HTMLInputElement;
        input.addEventListener("change", () => onChange(input.checked));
        return h("label", {class: "switch"}, input, h("span"));
    }

    private segmented<T extends string | number>(key: string, options: Array<[T, string]>, current: T, onChange: (v: T) => void): HTMLElement {
        return h(
            "div",
            {class: "segmented", role: "radiogroup"},
            ...options.map(([value, label]) =>
                h("button", {role: "radio", "aria-checked": String(value === current), "data-key": `${key}:${value}`, on: {click: () => value !== current && onChange(value)}}, label),
            ),
        );
    }

    private keys(text: string): string {
        return platformKeys(text, this.info?.platform ?? "");
    }

    private note(text: string | Node, warn = false): HTMLElement {
        return h("div", {class: `note ${warn ? "warn" : ""}`}, icon(warn ? "warning" : "info"), h("div", null, text));
    }

    // ------------------------------------------------------------------ accounts

    private accountsPage(): Node[] {
        const gmail = this.accounts.filter((a) => a.gmail);
        const others = this.accounts.filter((a) => !a.gmail);
        const rowFor = (a: AccountInfo, group: AccountInfo[]): HTMLElement => {
            const i = group.indexOf(a);
            const kind = a.kind === "gmail" ? "Gmail (Google sign-in)" : a.gmail ? "Gmail" : a.kind === "web" ? "Tuta (web view)" : "IMAP";
            const status = a.status === "needs-login" ? "Needs you to sign in again" : a.status === "error" ? a.statusDetail || "Connection problem" : a.status === "connecting" ? "Connecting…" : "";
            return h(
                "div",
                {class: "row"},
                h("div", {class: "row-text"}, h("div", {class: "row-label"}, a.name ? `${a.name} (${a.email})` : a.email), h("div", {class: "row-desc"}, status ? `${kind} · ${status}` : kind)),
                h(
                    "div",
                    {class: "row-control"},
                    h("button", {class: "icon-btn", title: "Move up", "aria-label": "Move up", disabled: i <= 0, on: {click: () => void this.move(a.id, -1)}}, icon("chevronUp")),
                    h("button", {class: "icon-btn", title: "Move down", "aria-label": "Move down", disabled: i >= group.length - 1, on: {click: () => void this.move(a.id, 1)}}, icon("chevronDown")),
                    a.status === "needs-login" || a.status === "error" ? h("button", {class: "btn", on: {click: () => void this.relogin(a)}}, "Sign in again") : null,
                    h("button", {class: "btn", on: {click: () => void this.editAccount(a)}}, "Edit"),
                    h("button", {class: "btn danger", on: {click: () => void invoke("accounts:remove", a.id).then(() => this.refresh())}}, "Remove"),
                ),
            );
        };
        return [
            ...this.header("Accounts", "Gmail accounts sit at the top of the accounts column, other mail below the line. Drag accounts in the column, or use the arrows here, to change the order. Your mail stays on the provider's servers."),
            h(
                "div",
                {style: {display: "flex", gap: "8px", "margin-bottom": "24px"}},
                h("button", {class: "btn primary", on: {click: () => void this.addGmail()}}, icon("plus"), "Add Gmail"),
                h("button", {class: "btn", on: {click: () => void this.addImap()}}, icon("plus"), "Add other mail (IMAP)"),
                h("button", {class: "btn", on: {click: () => void this.addTuta()}}, icon("globe"), "Add Tuta"),
            ),
            gmail.length ? this.group("Gmail", ...gmail.map((a) => rowFor(a, gmail))) : h("span"),
            others.length ? this.group("Other mail", ...others.map((a) => rowFor(a, others))) : h("span"),
            this.group(
                "Checking for mail",
                this.row(
                    "Check every",
                    "How often Central Station asks your accounts for new mail while it is running. IMAP accounts are also told about new mail straight away where the server supports it.",
                    this.segmented("sync", SYNC_INTERVALS.map((m) => [m, `${m} min`] as [number, string]), this.prefs.sync.intervalMinutes, (v) => void this.set({sync: {intervalMinutes: v}})),
                ),
            ),
            h(
                "details",
                {class: "advanced", open: this.google.configured},
                h("summary", null, "Advanced"),
                this.group(
                    "Gmail through Google sign-in",
                    this.row(
                        "Your Google Cloud client",
                        this.google.configured
                            ? `Configured: ${this.google.clientId}. Used by Gmail accounts added with Google sign-in. Stored encrypted on this computer.`
                            : "Only for signing in with Google instead of an app password. Needs a free OAuth client from your own Google Cloud project.",
                        h(
                            "div",
                            {class: "row-control"},
                            h("button", {class: "btn", on: {click: () => void this.googleSetup()}}, this.google.configured ? "Change" : "Set up"),
                            this.google.configured
                                ? h(
                                      "button",
                                      {
                                          class: "btn ghost",
                                          on: {
                                              click: () =>
                                                  void modal("Remove Google client?", "Gmail accounts added with Google sign-in will stop syncing until you add a client again.", [
                                                      {label: "Cancel", value: "no"},
                                                      {label: "Remove", value: "yes", danger: true},
                                                  ]).then(async (r) => {
                                                      if (r === "yes") await invoke("google:set-client", "", "").then(() => this.refresh());
                                                  }),
                                          },
                                      },
                                      "Remove",
                                  )
                                : null,
                        ),
                    ),
                    this.row("Add a Gmail account this way", "Opens Google's sign-in page in your browser.", h("button", {class: "btn", on: {click: () => void this.addGmailOAuth()}}, icon("plus"), "Add with Google sign-in")),
                    this.row("Step-by-step guide", "How to create the Google Cloud project and client.", h("button", {class: "btn ghost", on: {click: () => void invoke("app:open-link", GOOGLE_GUIDE_URL)}}, icon("external"), "Open guide")),
                ),
            ),
            this.info.encryption === "unavailable"
                ? this.note("This computer has no system key store available (on Linux, install and unlock a Secret Service such as GNOME Keyring or KWallet). Passwords and Google sign-ins are kept in memory only and you will need to sign in again after each restart.", true)
                : h("span"),
        ];
    }

    private async move(id: string, delta: number): Promise<void> {
        const ids = this.accounts.map((a) => a.id);
        const i = ids.indexOf(id);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j]!, ids[i]!];
        await invoke("accounts:reorder", ids);
        await this.refresh();
    }

    private async editAccount(a: AccountInfo): Promise<void> {
        const name = h("input", {class: "text-input", value: a.name, placeholder: "Your name as recipients see it"}) as HTMLInputElement;
        let colour = a.color;
        const swatches = h(
            "div",
            {class: "swatches", role: "radiogroup", "aria-label": "Colour"},
            ...ACCOUNT_COLOURS.map((c) => {
                const b = h("button", {class: `swatch ${c ? "" : "default"}`, role: "radio", title: c || "Accent colour", "aria-checked": String(c === colour), style: c ? {background: c} : {}}) as HTMLButtonElement;
                b.addEventListener("click", () => {
                    colour = c;
                    for (const x of swatches.children) x.setAttribute("aria-checked", String(x === b));
                });
                return b;
            }),
        );
        const sig = h("textarea", {class: "text-input", rows: "4", placeholder: "Added to new messages, replies and forwards"}) as HTMLTextAreaElement;
        sig.value = a.signature;
        const body = h(
            "div",
            null,
            a.kind !== "web" ? h("label", {class: "field"}, h("span", null, "Sender name"), name) : null,
            h("div", {class: "field"}, h("span", null, "Colour in the accounts column"), swatches),
            a.kind !== "web" ? h("label", {class: "field"}, h("span", null, "Signature"), sig) : null,
        );
        const r = await modal(`Edit ${a.email}`, body, [
            {label: "Cancel", value: "cancel"},
            {label: "Save", value: "ok", primary: true},
        ]);
        if (r !== "ok") return;
        await invoke("accounts:update", a.id, {name: name.value.trim(), color: colour, signature: sig.value});
        await this.refresh();
    }

    async relogin(a: AccountInfo): Promise<void> {
        try {
            if (a.kind === "gmail") {
                const wait = this.waitDialog("Continue in your browser", `Sign in as ${a.email} in the browser window that just opened, then come back here.`);
                try {
                    await invoke("accounts:relogin", a.id);
                } finally {
                    wait();
                }
            } else if (a.kind === "imap") {
                const pw = h("input", {class: "text-input wide", type: "password", autocomplete: "off"}) as HTMLInputElement;
                pw.addEventListener("keydown", (e) => e.key === "Enter" && (pw.closest(".modal")?.querySelector(".btn.primary") as HTMLElement | null)?.click());
                const r = await modal(`Sign in to ${a.email}`, h("div", null, a.gmail ? this.appPasswordHelp() : null, h("label", {class: "field"}, h("span", null, a.gmail ? "App password" : "Password or app password"), pw)), [
                    {label: "Cancel", value: "cancel"},
                    {label: "Sign in", value: "ok", primary: true},
                ]);
                if (r !== "ok" || !pw.value) return;
                await invoke("accounts:relogin", a.id, pw.value);
            }
            await this.refresh();
        } catch (e) {
            await modal("Sign-in failed", errorText(e), [{label: "OK", value: "ok", primary: true}]);
        }
    }

    /** Shows a non-blocking "please wait" dialog; returns a function that closes it. */
    private waitDialog(title: string, text: string): () => void {
        const overlay = h("div", {class: "modal-overlay"}, h("div", {class: "modal", role: "dialog", "aria-modal": "true"}, h("h2", {class: "modal-title"}, title), h("div", {class: "modal-body"}, text)));
        document.body.append(overlay);
        return () => overlay.remove();
    }

    /** Entry point from the accounts column's "Add account" button. */
    async addAccountFlow(): Promise<void> {
        const r = await modal(
            "Add an account",
            h(
                "div",
                null,
                h("p", null, "Gmail connects with an app password that you make on Google's site. Other providers such as Yahoo, iCloud, GMX, Fastmail or your own domain connect over IMAP, usually with an app password. Tuta opens its own web app inside Central Station."),
            ),
            [
                {label: "Cancel", value: "cancel"},
                {label: "Tuta", value: "tuta"},
                {label: "Other mail (IMAP)", value: "imap"},
                {label: "Gmail", value: "gmail", primary: true},
            ],
        );
        if (!this.prefs) await this.load();
        if (r === "gmail") await this.addGmail();
        else if (r === "imap") await this.addImap();
        else if (r === "tuta") await this.addTuta();
    }

    private async googleSetup(): Promise<boolean> {
        const id = h("input", {class: "text-input", value: this.google.clientId, placeholder: "1234567890-abc.apps.googleusercontent.com", autocomplete: "off", spellcheck: false}) as HTMLInputElement;
        const secret = h("input", {class: "text-input", type: "password", placeholder: "GOCSPX-…", autocomplete: "off"}) as HTMLInputElement;
        const err = h("div", {class: "form-error", hidden: true});
        const body = h(
            "div",
            null,
            h("p", null, "You only need this to sign in with Google instead of an app password. The OAuth client belongs to you, so no one else is involved. Do this once:"),
            h(
                "ol",
                {class: "steps"},
                h("li", null, "Create a project in Google Cloud Console and enable the Gmail API."),
                h("li", null, "Set up the OAuth consent screen as External, add yourself as a user and publish it (In production) so sign-ins do not expire after 7 days."),
                h("li", null, "Create an OAuth client ID of type Desktop app and paste its ID and secret below."),
            ),
            h(
                "div",
                {style: {display: "flex", gap: "8px", "margin-bottom": "12px"}},
                h("button", {class: "btn", on: {click: () => void action("open-google-console")}}, icon("external"), "Open Google Cloud Console"),
                h("button", {class: "btn ghost", on: {click: () => void invoke("app:open-link", GOOGLE_GUIDE_URL)}}, "Detailed guide"),
            ),
            h("label", {class: "field"}, h("span", null, "Client ID"), id),
            h("label", {class: "field"}, h("span", null, "Client secret"), secret),
            err,
        );
        for (;;) {
            const r = await modal("Google set-up", body, [
                {label: "Cancel", value: "cancel"},
                {label: "Save", value: "ok", primary: true},
            ]);
            if (r !== "ok") return false;
            try {
                await invoke("google:set-client", id.value, secret.value);
                this.google = await invoke<GoogleClientInfo>("google:get-client");
                this.renderPage(true);
                return true;
            } catch (e) {
                err.textContent = errorText(e);
                err.hidden = false;
            }
        }
    }

    private appPasswordHelp(): HTMLElement {
        return h(
            "div",
            null,
            h(
                "ol",
                {class: "steps"},
                h("li", null, "Open Google's app passwords page and sign in. 2-Step Verification must be on."),
                h("li", null, "Type a name such as Central Station and press Create."),
                h("li", null, "Copy the 16 letters Google shows and paste them below."),
            ),
            h("div", {style: {"margin-bottom": "12px"}}, h("button", {class: "btn", type: "button", on: {click: () => void invoke("app:open-link", APP_PASSWORDS_URL)}}, icon("external"), "Open app passwords")),
        );
    }

    /** The normal way to add Gmail: address and app password, everything else is filled in. */
    private async addGmail(): Promise<void> {
        if (!this.presets.length) this.presets = await invoke<ImapPreset[]>("accounts:presets");
        const preset = this.presets.find((p) => p.id === "gmail")!;
        const email = h("input", {class: "text-input", type: "email", placeholder: "you@gmail.com", autocomplete: "off", spellcheck: false}) as HTMLInputElement;
        const name = h("input", {class: "text-input", placeholder: "Your name as recipients see it"}) as HTMLInputElement;
        const password = h("input", {class: "text-input", type: "password", placeholder: "16 letters", autocomplete: "off"}) as HTMLInputElement;
        const err = h("div", {class: "form-error", hidden: true});
        const fail = (text: string) => {
            err.textContent = text;
            err.hidden = false;
        };
        const body = h(
            "div",
            null,
            this.appPasswordHelp(),
            h("label", {class: "field"}, h("span", null, "Gmail address"), email),
            h("label", {class: "field"}, h("span", null, "Your name"), name),
            h("label", {class: "field"}, h("span", null, "App password"), password),
            err,
        );
        for (;;) {
            const r = await modal("Add Gmail", body, [
                {label: "Cancel", value: "cancel"},
                {label: "Add account", value: "ok", primary: true},
            ]);
            if (r !== "ok") return;
            const address = email.value.trim();
            if (!isEmail(address)) {
                fail("Enter a valid e-mail address.");
                continue;
            }
            if (password.value.replace(/\s/g, "").length !== 16) {
                fail("An app password has 16 letters. Your normal Google password does not work here.");
                continue;
            }
            const close = this.waitDialog("Connecting…", `Checking ${address} with Google.`);
            try {
                const req: AddImapRequest = {email: address, name: name.value.trim(), password: password.value, settings: {...preset.settings, username: address, folders: {sent: "", drafts: "", trash: ""}}};
                await invoke<AccountInfo>("accounts:add-imap", req);
                close();
                this.onAccountsChanged?.();
                await this.refresh();
                return;
            } catch (e) {
                close();
                fail(errorText(e));
            }
        }
    }

    /** Advanced: Gmail API with the user's own Google Cloud client. */
    private async addGmailOAuth(): Promise<void> {
        this.google = await invoke<GoogleClientInfo>("google:get-client");
        if (!this.google.configured && !(await this.googleSetup())) return;
        const close = this.waitDialog("Continue in your browser", "Choose the Gmail account in the browser window that just opened and allow access. Central Station gets a sign-in for this computer only; your password never passes through it.");
        try {
            await invoke<AccountInfo>("accounts:add-gmail");
            close();
            this.onAccountsChanged?.();
        } catch (e) {
            close();
            await modal("Gmail sign-in did not finish", errorText(e), [{label: "OK", value: "ok", primary: true}]);
        }
        await this.refresh();
    }

    private async addTuta(): Promise<void> {
        const label = await promptText("Add Tuta", "Name in the accounts column (you sign in on the next screen)", "Tuta");
        if (label === null) return;
        try {
            await invoke<AccountInfo>("accounts:add-web", label.trim() || "Tuta");
            this.onAccountsChanged?.();
            await action("close-settings");
        } catch (e) {
            await modal("Could not add Tuta", errorText(e), [{label: "OK", value: "ok", primary: true}]);
        }
    }

    private async addImap(): Promise<void> {
        if (!this.presets.length) this.presets = await invoke<ImapPreset[]>("accounts:presets");
        const email = h("input", {class: "text-input", type: "email", placeholder: "you@example.com", autocomplete: "off", spellcheck: false}) as HTMLInputElement;
        const name = h("input", {class: "text-input", placeholder: "Your name as recipients see it"}) as HTMLInputElement;
        const password = h("input", {class: "text-input", type: "password", autocomplete: "off"}) as HTMLInputElement;
        const hint = h("div", {class: "row-desc", hidden: true});
        const sec = (value: "tls" | "starttls") => {
            const s = h("select", {class: "text-input"}, h("option", {value: "tls"}, "SSL/TLS"), h("option", {value: "starttls"}, "STARTTLS")) as HTMLSelectElement;
            s.value = value;
            return s;
        };
        const imapHost = h("input", {class: "text-input", placeholder: "imap.example.com", spellcheck: false}) as HTMLInputElement;
        const imapPort = h("input", {class: "text-input", type: "number", value: "993"}) as HTMLInputElement;
        const imapSec = sec("tls");
        const smtpHost = h("input", {class: "text-input", placeholder: "smtp.example.com", spellcheck: false}) as HTMLInputElement;
        const smtpPort = h("input", {class: "text-input", type: "number", value: "465"}) as HTMLInputElement;
        const smtpSec = sec("tls");
        const username = h("input", {class: "text-input", placeholder: "Usually your full address", spellcheck: false}) as HTMLInputElement;
        const saveSent = h("input", {type: "checkbox", checked: true}) as HTMLInputElement;
        const fSent = h("input", {class: "text-input", placeholder: "Automatic"}) as HTMLInputElement;
        const fDrafts = h("input", {class: "text-input", placeholder: "Automatic"}) as HTMLInputElement;
        const fTrash = h("input", {class: "text-input", placeholder: "Automatic"}) as HTMLInputElement;
        const status = h("div", {hidden: true});
        let userTouched = false;
        let helpUrl = "";
        username.addEventListener("input", () => (userTouched = true));
        const applyPreset = () => {
            const domain = email.value.trim().toLowerCase().split("@")[1] ?? "";
            if (!userTouched) username.value = email.value.trim();
            const p = this.presets.find((x) => x.domains.includes(domain));
            if (!p) {
                hint.hidden = true;
                helpUrl = "";
                if (domain && !imapHost.value) {
                    imapHost.value = `imap.${domain}`;
                    smtpHost.value = `smtp.${domain}`;
                }
                return;
            }
            imapHost.value = p.settings.imapHost;
            imapPort.value = String(p.settings.imapPort);
            imapSec.value = p.settings.imapSecurity;
            smtpHost.value = p.settings.smtpHost;
            smtpPort.value = String(p.settings.smtpPort);
            smtpSec.value = p.settings.smtpSecurity;
            saveSent.checked = p.settings.saveSent;
            helpUrl = p.helpUrl;
            hint.replaceChildren(`${p.name}: ${p.hint} `, p.helpUrl ? h("button", {class: "btn ghost", style: {height: "22px", padding: "0 6px"}, on: {click: () => void invoke("app:open-link", helpUrl)}}, "How?") : "");
            hint.hidden = false;
        };
        email.addEventListener("change", applyPreset);
        email.addEventListener("blur", applyPreset);
        const settings = (): ImapSettings => ({
            imapHost: imapHost.value.trim(),
            imapPort: Number(imapPort.value) || 993,
            imapSecurity: imapSec.value as "tls" | "starttls",
            smtpHost: smtpHost.value.trim(),
            smtpPort: Number(smtpPort.value) || 465,
            smtpSecurity: smtpSec.value as "tls" | "starttls",
            username: username.value.trim() || email.value.trim(),
            saveSent: saveSent.checked,
            folders: {sent: fSent.value.trim(), drafts: fDrafts.value.trim(), trash: fTrash.value.trim()},
        });
        const request = (): AddImapRequest | null => {
            if (!isEmail(email.value)) {
                showStatus("Enter a valid e-mail address.", true);
                return null;
            }
            if (!password.value) {
                showStatus("Enter the password or app password.", true);
                return null;
            }
            return {email: email.value.trim(), name: name.value.trim(), password: password.value, settings: settings()};
        };
        const showStatus = (text: string, error: boolean) => {
            status.className = error ? "form-error" : "form-ok";
            status.textContent = text;
            status.hidden = false;
        };
        const test = h("button", {class: "btn"}, "Test connection") as HTMLButtonElement;
        test.addEventListener("click", () => {
            const req = request();
            if (!req) return;
            test.disabled = true;
            showStatus("Testing…", false);
            void invoke("accounts:test-imap", req)
                .then(() => showStatus("Connected to both servers.", false))
                .catch((e) => showStatus(errorText(e), true))
                .finally(() => (test.disabled = false));
        });
        const advanced = h(
            "details",
            null,
            h("summary", {style: {cursor: "pointer", "margin-bottom": "8px"}}, "Server settings"),
            h("div", {class: "form-grid"}, h("label", {class: "field"}, h("span", null, "Incoming (IMAP) server"), imapHost), h("label", {class: "field"}, h("span", null, "Port"), imapPort), h("label", {class: "field"}, h("span", null, "Security"), imapSec)),
            h("div", {class: "form-grid"}, h("label", {class: "field"}, h("span", null, "Outgoing (SMTP) server"), smtpHost), h("label", {class: "field"}, h("span", null, "Port"), smtpPort), h("label", {class: "field"}, h("span", null, "Security"), smtpSec)),
            h("label", {class: "field"}, h("span", null, "User name"), username),
            h("label", {class: "field", style: {"flex-direction": "row", "align-items": "center", gap: "8px"}}, saveSent, h("span", null, "Save a copy of sent mail in the Sent folder (turn off if the server does it itself)")),
            h("div", {class: "form-grid", style: {"grid-template-columns": "1fr 1fr 1fr"}}, h("label", {class: "field"}, h("span", null, "Sent folder"), fSent), h("label", {class: "field"}, h("span", null, "Drafts folder"), fDrafts), h("label", {class: "field"}, h("span", null, "Trash folder"), fTrash)),
        );
        const body = h(
            "div",
            null,
            h("label", {class: "field"}, h("span", null, "E-mail address"), email),
            hint,
            h("label", {class: "field"}, h("span", null, "Your name"), name),
            h("label", {class: "field"}, h("span", null, "Password or app password"), password),
            advanced,
            h("div", {style: {"margin-top": "8px"}}, test),
            status,
        );
        for (;;) {
            const r = await modal("Add other mail (IMAP)", body, [
                {label: "Cancel", value: "cancel"},
                {label: "Add account", value: "ok", primary: true},
            ]);
            if (r !== "ok") return;
            const req = request();
            if (!req) continue;
            const close = this.waitDialog("Connecting…", `Checking ${req.email} with its servers.`);
            try {
                await invoke<AccountInfo>("accounts:add-imap", req);
                close();
                this.onAccountsChanged?.();
                await this.refresh();
                return;
            } catch (e) {
                close();
                showStatus(errorText(e), true);
            }
        }
    }

    // ------------------------------------------------------------------ appearance

    private activeMode(): "light" | "dark" {
        const t = this.prefs.appearance.theme;
        if (t === "system") return this.systemDark ? "dark" : "light";
        return THEMES[t].mode;
    }

    private themeCard(id: ThemeId, selected: boolean, onPick: () => void): HTMLElement {
        const t = THEMES[id].tokens;
        const mini = h(
            "div",
            {class: "mini", style: {"--m-chrome": t.chrome, "--m-sidebar": t.sidebar, "--m-list": t.list, "--m-unread": t.listUnread, "--m-reader": t.reader, "--m-text": t.text, "--m-border": t.borderWeak, "--m-accent": t.accent}},
            h("div", {class: "mini-side"}, h("i"), h("i"), h("i"), h("i")),
            h("div", {class: "mini-list"}, h("div", {class: "mini-item sel"}, h("i"), h("i")), h("div", {class: "mini-item unread"}, h("i"), h("i")), h("div", {class: "mini-item"}, h("i"), h("i"))),
            h("div", {class: "mini-read"}, h("i"), h("i"), h("i"), h("i", {style: {width: "70%"}})),
        );
        return h(
            "button",
            {class: "theme-card", role: "radio", "aria-checked": String(selected), "data-key": `theme:${id}`, on: {click: onPick}},
            mini,
            h("div", {class: "tc-meta"}, h("div", {class: "tc-name"}, THEMES[id].name), h("div", {class: "tc-desc"}, THEMES[id].mode === "dark" ? "Dark" : "Light")),
        );
    }

    private appearance(): Node[] {
        const a = this.prefs.appearance;
        const mode: "system" | "light" | "dark" = a.theme === "system" ? "system" : THEMES[a.theme].mode;
        const lights = THEME_IDS.filter((id) => THEMES[id].mode === "light");
        const darks = THEME_IDS.filter((id) => THEMES[id].mode === "dark");
        const pickTheme = (id: ThemeId) => {
            const patch: DeepPartial<Prefs["appearance"]> = THEMES[id].mode === "dark" ? {darkTheme: id} : {lightTheme: id};
            if (a.theme !== "system") patch.theme = id;
            void this.set({appearance: patch});
        };
        const activeMode = this.activeMode();
        const swatches = h(
            "div",
            {class: "swatches", role: "radiogroup", "aria-label": "Accent colour"},
            ...ACCENT_PRESETS.map((p) => {
                const value = p.light ? `preset:${p.name}` : null;
                return h("button", {
                    class: `swatch ${p.light ? "" : "default"}`,
                    role: "radio",
                    title: p.name,
                    "aria-label": p.name,
                    "aria-checked": String(a.accent === value),
                    "data-key": `accent:${p.name}`,
                    style: p.light ? {background: activeMode === "dark" ? p.dark : p.light} : {},
                    on: {click: () => void this.set({appearance: {accent: value}})},
                });
            }),
        );
        const custom = h("input", {type: "color", class: "color-input", title: "Custom accent colour", "aria-label": "Custom accent colour", "data-key": "accent:custom", value: a.accent && a.accent.startsWith("#") ? a.accent : "#7a5af0"}) as HTMLInputElement;
        custom.addEventListener("change", () => void this.set({appearance: {accent: custom.value}}));
        const scale = h("input", {type: "range", min: "80", max: "150", step: "5", value: String(Math.round(a.uiScale * 100)), "data-key": "scale"}) as HTMLInputElement;
        const scaleLabel = h("span", {class: "mono", style: {width: "44px", "text-align": "right"}}, `${Math.round(a.uiScale * 100)}%`);
        scale.addEventListener("input", () => (scaleLabel.textContent = `${scale.value}%`));
        scale.addEventListener("change", () => void this.set({appearance: {uiScale: Number(scale.value) / 100}}));
        return [
            ...this.header("Appearance", "Pick a colour scheme for light and dark, an accent colour and how the lists look. Changes apply instantly."),
            this.group(
                "Theme",
                this.row("Mode", "Follow your system's light or dark setting, or keep one fixed.", this.segmented("mode", [["system", "System"], ["light", "Light"], ["dark", "Dark"]], mode, (m) => void this.set({appearance: {theme: m === "system" ? "system" : m === "light" ? a.lightTheme : a.darkTheme}}))),
                h("div", {class: "row stack"}, h("div", {class: "row-label"}, "Light theme"), h("div", {class: "theme-grid", style: {padding: "4px 0 0"}}, ...lights.map((id) => this.themeCard(id, a.lightTheme === id, () => pickTheme(id))))),
                h("div", {class: "row stack"}, h("div", {class: "row-label"}, "Dark theme"), h("div", {class: "theme-grid", style: {padding: "4px 0 0"}}, ...darks.map((id) => this.themeCard(id, a.darkTheme === id, () => pickTheme(id))))),
            ),
            this.group(
                "Colour & size",
                this.row("Accent colour", "Used for selection, buttons, badges and focus. Presets adapt to light and dark.", h("div", {class: "swatches"}, swatches, custom)),
                this.row("Interface size", this.keys("Scales the whole window. Also Ctrl + / Ctrl − / Ctrl 0."), h("div", {class: "row-control"}, scale, scaleLabel)),
                this.row("Reduce motion", "Turn off animations and transitions.", this.toggle("reduce-motion", a.reduceMotion, (v) => void this.set({appearance: {reduceMotion: v}}))),
            ),
            this.group(
                "Lists",
                this.row("Density", "Spacing of accounts, folders and messages. Compact hides the preview line.", this.segmented("density", [["compact", "Compact"], ["comfortable", "Comfortable"], ["spacious", "Spacious"]], a.density, (v) => void this.set({appearance: {density: v}}))),
                this.row("Selected message", "How the message in the preview is highlighted.", this.segmented("selection", [["tint", "Tinted"], ["fill", "Filled"], ["outline", "Outline"]], a.selectionStyle, (v) => void this.set({appearance: {selectionStyle: v}}))),
                this.row("Unread messages", "How unread messages stand out.", this.segmented("unread", [["bold", "Bold"], ["accent", "Accent bar"], ["tint", "Tinted"]], a.unreadStyle, (v) => void this.set({appearance: {unreadStyle: v}}))),
                this.row("Read messages", "Soften messages you have already read.", this.segmented("read", [["muted", "Muted"], ["plain", "Plain"]], a.readStyle, (v) => void this.set({appearance: {readStyle: v}}))),
            ),
        ];
    }

    // ------------------------------------------------------------------ reading

    private reading(): Node[] {
        const r = this.prefs.reading;
        const trusted = r.trustedSenders;
        return [
            ...this.header("Reading", "How messages are shown in the preview column and in message windows."),
            this.group(
                null,
                this.row(
                    "Remote images",
                    "Remote images can tell senders when and where you opened a message. When allowed, Central Station fetches them itself without cookies and puts them into the message.",
                    this.segmented("images", [["ask", "Ask first"], ["always", "Always show"]], r.remoteImages, (v) => void this.set({reading: {remoteImages: v}})),
                ),
                this.row(
                    "Mark as read",
                    "When a message in the preview counts as read.",
                    this.segmented("mark-read", [[0, "Straight away"], [1, "After 1 s"], [3, "After 3 s"], [-1, "Never"]], r.markReadAfter, (v) => void this.set({reading: {markReadAfter: v}})),
                ),
                this.row("Dates in the message list", "Show the actual date instead of “Yesterday” or the day of the week. Today's messages keep their time.", this.toggle("actual-dates", r.actualDates, (v) => void this.set({reading: {actualDates: v}}))),
            ),
            this.group(
                "Senders whose images always load",
                ...(trusted.length
                    ? trusted.map((s) => this.row(s, null, h("button", {class: "btn ghost", on: {click: () => void this.set({reading: {trustedSenders: trusted.filter((x) => x !== s)}})}}, "Remove")))
                    : [this.row("None yet", "Choose “Always for this sender” above a message with blocked images.", null)]),
            ),
            this.group(
                "Keyboard",
                h(
                    "div",
                    {class: "shortcuts"},
                    ...(
                        [
                            ["Next / previous message", "↓ ↑  or  J K"],
                            ["Open in a window", "Enter or double-click"],
                            ["Reply / Reply all / Forward", "R / A / F"],
                            ["Mark read or unread", "U"],
                            ["Delete (Shift: forever)", "Delete"],
                            ["Select several", this.keys("Ctrl-click, Shift-click, Ctrl A")],
                            ["Write a message", this.keys("Ctrl N")],
                            ["Check for new mail", "F5"],
                        ] as Array<[string, string]>
                    ).flatMap(([a, k]) => [h("span", null, a), h("kbd", null, k)]),
                ),
            ),
        ];
    }

    private notifications(): Node[] {
        const n = this.prefs.notifications;
        return [
            ...this.header("Notifications", "Central Station checks your accounts while it is running, including in the tray, and tells you about new mail in your inboxes."),
            this.group(
                null,
                this.row("Desktop notifications", "Show a system notification when new mail arrives. Click it to open that inbox.", this.toggle("notif", n.enabled, (v) => void this.set({notifications: {enabled: v}}))),
                this.row("Show sender and subject", "Off: notifications only say which account has new mail, which is more private on a shared screen.", this.toggle("notif-details", n.showDetails, (v) => void this.set({notifications: {showDetails: v}}), !n.enabled)),
                this.row("Unread badge", "Show the total number of unread inbox messages on the taskbar or launcher icon and in the tray.", this.toggle("badge", n.unreadBadge, (v) => void this.set({notifications: {unreadBadge: v}}))),
            ),
            this.note("To keep receiving notifications with the window closed, turn on “Keep running in the tray when closed” under Window & startup."),
        ];
    }

    private windowPage(): Node[] {
        const t = this.prefs.tray;
        const linux = this.info.platform === "linux";
        return [
            ...this.header("Window & startup", "Desktop integration. Central Station runs no background services of its own."),
            this.group(
                "Tray",
                this.row("Show tray icon", "Quick access to Central Station from the system tray.", this.toggle("tray", t.enabled, (v) => void this.set({tray: {enabled: v}}))),
                this.row("Keep running in the tray when closed", "Closing the window hides it instead of quitting, so new mail is still noticed.", this.toggle("close-tray", t.closeToTray, (v) => void this.set({tray: {closeToTray: v}}), !t.enabled)),
                this.row("Minimise to the tray", "Minimising hides the window from the taskbar. Click the tray icon to bring it back.", this.toggle("min-tray", t.minimizeToTray, (v) => void this.set({tray: {minimizeToTray: v}}), !t.enabled)),
            ),
            this.shortcutsGroup(),
            this.group(
                "Startup",
                this.row("Launch at login", this.info.packaged ? "Start Central Station when you sign in to your computer." : "Available in the installed app only.", this.toggle("login", this.prefs.startup.launchAtLogin, (v) => void this.set({startup: {launchAtLogin: v}}), !this.info.packaged)),
                this.row("Start hidden in the tray", "When launched at login, start minimised to the tray.", this.toggle("start-min", t.startMinimized, (v) => void this.set({tray: {startMinimized: v}}), !t.enabled)),
            ),
            linux
                ? this.group(
                      "Linux",
                      this.row("Use the native window frame", "Use your window manager's decorations instead of the integrated title bar (useful on some Wayland compositors such as Hyprland). Restart required.", this.toggle("native-frame", this.prefs.window.nativeFrame, (v) => void this.set({window: {nativeFrame: v}}))),
                  )
                : h("span"),
        ];
    }

    private shortcutsGroup(): HTMLElement {
        const s = this.shortcuts;
        if (!s) {
            void invoke<ShortcutStatus>("shortcuts:status").then((r) => {
                this.shortcuts = r;
                if (this.section === "window") this.renderPage(true);
            });
            return this.group("Shortcuts", this.row("Checking shortcuts…", null, null));
        }
        const win = s.platform === "win32";
        const change = (kind: ShortcutKind, on: boolean) =>
            void invoke<ShortcutStatus>("shortcuts:set", kind, on)
                .then((r) => {
                    this.shortcuts = r;
                    this.shortcutError = null;
                })
                .catch((e) => {
                    this.shortcutError = errorText(e);
                })
                .finally(() => this.renderPage(true));
        const btn = (kind: ShortcutKind, present: boolean) => h("button", {class: "btn", "data-key": `sc-${kind}`, disabled: !s.canManage, on: {click: () => change(kind, !present)}}, present ? "Remove" : "Add");
        const launcherDesc = s.launcherManagedBySystem
            ? "Installed by the Central Station package and managed by your package manager."
            : win
              ? "Shows Central Station in the Start menu and Windows search."
              : "Shows Central Station in your launcher (for example Omarchy's app menu).";
        return this.group(
            "Shortcuts",
            this.row("Desktop shortcut", s.desktop ? "A Central Station icon is on your desktop." : "No Central Station icon on your desktop.", btn("desktop", s.desktop)),
            this.row(win ? "Start menu shortcut" : "Application launcher entry", launcherDesc, s.launcherManagedBySystem ? h("span", {class: "row-desc"}, "Installed") : btn("launcher", s.launcher)),
            win
                ? this.row("Taskbar", "Windows only lets you pin apps yourself: right-click the Central Station button on the taskbar and choose Pin to taskbar.", null)
                : this.row("Dock / panel", "Pin Central Station from your desktop's launcher if it supports pinning.", null),
            !s.canManage ? this.note("Shortcuts can be managed in the installed app only (this is a development build).") : h("span"),
            this.shortcutError ? this.note(this.shortcutError, true) : h("span"),
        );
    }

    private downloads(): Node[] {
        const d = this.prefs.downloads;
        return [
            ...this.header("Attachments", "Clicking an attachment opens a preview, held in memory only. Nothing is written to disk unless you save it."),
            this.group(
                "Preview",
                this.row(
                    "Open attachments in",
                    "Applies to the preview column. Messages in their own window always use a separate preview window.",
                    this.segmented("att-view", [["window", "Separate window"], ["inline", "Preview column"]], this.prefs.reading.attachmentView, (v) => void this.set({reading: {attachmentView: v}})),
                ),
                this.note("The preview shows PDF, Word, Excel, PowerPoint, images, text, CSV, audio, video, HTML (without scripts or remote content) and archive listings, all on this computer. Macros and scripts never run, and closing the preview releases the file."),
            ),
            this.group(
                "Saving",
                this.row("When saving an attachment", null, this.segmented("dl-mode", [["ask", "Ask where to save"], ["folder", "Save to folder"]], d.mode, (v) => void this.set({downloads: {mode: v}}))),
                this.row(
                    "Download folder",
                    d.folder || "System Downloads folder",
                    h(
                        "div",
                        {class: "row-control"},
                        h("button", {class: "btn", on: {click: () => void action("choose-download-folder").then(() => this.refresh())}}, icon("folder"), "Choose…"),
                        h("button", {class: "btn ghost", on: {click: () => void action("open-download-folder")}}, "Open"),
                    ),
                ),
            ),
        ];
    }

    // ------------------------------------------------------------------ storage

    private storage(): Node[] {
        const s = this.prefs.storage;
        const container = h("div", null, h("div", {class: "card meter-wrap"}, h("div", {class: "row-desc"}, "Measuring…")));
        const refresh = async (clear?: StorageClearKind) => {
            if (this.storageBusy) return;
            this.storageBusy = true;
            try {
                this.storageReport = clear ? await invoke<StorageReport>("storage:clear", clear) : await invoke<StorageReport>("storage:report");
            } finally {
                this.storageBusy = false;
            }
            container.replaceChildren(this.storageMeter(this.storageReport, refresh));
        };
        if (this.storageReport) container.replaceChildren(this.storageMeter(this.storageReport, refresh));
        void refresh();
        const chips = (key: string, values: readonly number[], current: number, set: (v: number) => void, label: string) =>
            h(
                "div",
                {class: "chips", role: "radiogroup", "aria-label": label},
                ...values.map((mb) => h("button", {class: "chip", role: "radio", "aria-checked": String(current === mb), "data-key": `${key}:${mb}`, on: {click: () => set(mb)}}, `${mb} MB`)),
            );
        return [
            ...this.header("Storage", "Central Station keeps no mailbox archive. Messages and attachments are fetched when you open them and held in memory. On disk there are only your settings, encrypted sign-ins, a small encrypted list of recent message headers so folders open instantly, and Tuta's own web data."),
            h("section", {class: "group"}, h("h3", {class: "group-title"}, "Usage"), container),
            this.group(
                "Limits",
                this.row("Storage allowance", "Target ceiling for all of Central Station's data. Installation files and your saved attachments are not counted.", chips("allow", STORAGE_ALLOWANCE_PRESETS_MB, s.allowanceMB, (v) => void this.set({storage: {allowanceMB: v}}), "Storage allowance")),
                this.row("Header cache", "Encrypted message lists (first page of each folder) kept between sessions. Oldest entries go first when full.", chips("headers", HEADER_CACHE_PRESETS_MB, s.headerCacheMB, (v) => void this.set({storage: {headerCacheMB: v}}), "Header cache size")),
                this.row("Automatic cleanup", "When usage exceeds the allowance, clear caches automatically (never your sign-ins or settings).", this.toggle("auto-clean", s.autoCleanup, (v) => void this.set({storage: {autoCleanup: v}}))),
            ),
        ];
    }

    private storageMeter(r: StorageReport, refresh: (k?: StorageClearKind) => Promise<void>): Node {
        const b = r.breakdown;
        const segments: Array<[string, number, string]> = [
            ["Header cache (encrypted)", b.headerCache, "var(--c-accent)"],
            ["Tuta web data", b.webAccounts, "var(--c-info)"],
            ["Engine caches", b.engineCache, "color-mix(in oklab, var(--c-accent) 55%, var(--c-reader))"],
            ["Site data", b.siteData, "var(--c-success)"],
            ["Preview copies", b.previewTemp, "var(--c-warning)"],
            ["Logs & settings", b.logs + b.settings, "var(--c-text-hint)"],
            ["Other", b.other, "var(--c-strong)"],
        ];
        const scale = Math.max(r.total, r.allowanceBytes);
        const meter = h(
            "div",
            {class: `meter ${r.overAllowance ? "over" : ""}`, role: "img", "aria-label": `${formatBytes(r.total)} of ${formatBytes(r.allowanceBytes)} used`},
            ...segments.map(([, v, c]) => h("span", {style: {width: `${(v / scale) * 100}%`, background: c}})),
        );
        const legend = h("div", {class: "legend"}, ...segments.map(([name, v, c]) => h("div", {class: "legend-row"}, h("span", {class: "dot", style: {background: c}}), h("span", {class: "name"}, name), h("span", {class: "val"}, formatBytes(v)))));
        const pct = Math.round((r.total / r.allowanceBytes) * 100);
        const btn = (label: string, kind: StorageClearKind, cls = "btn", confirmText = "") => {
            const el = h("button", {class: cls}, label) as HTMLButtonElement;
            el.addEventListener("click", async () => {
                if (confirmText && (await modal("Are you sure?", confirmText, [{label: "Cancel", value: "no"}, {label: "Clear", value: "yes", danger: true}])) !== "yes") return;
                el.disabled = true;
                void refresh(kind);
            });
            return el;
        };
        return h(
            "div",
            null,
            h(
                "div",
                {class: "card meter-wrap"},
                h("div", {class: "meter-head"}, h("div", {class: "meter-value"}, formatBytes(r.total), h("small", null, `  of ${formatBytes(r.allowanceBytes)} allowance · ${pct}%`)), h("button", {class: "btn ghost", on: {click: () => void refresh()}}, "Refresh")),
                meter,
                legend,
            ),
            h(
                "div",
                {class: "card", style: {"margin-top": "12px"}},
                this.row("In memory now", `${r.memory.messages} message${r.memory.messages === 1 ? "" : "s"} (${formatBytes(r.memory.bytes)}), ${r.memory.openViewers} preview window${r.memory.openViewers === 1 ? "" : "s"} open. Released as you go, never written to disk.`, null),
                this.row("Header cache", `Budget ${formatBytes(r.headerCacheBudgetBytes)}. Folders show the server's list again after clearing.`, btn("Clear", "headers")),
                this.row("Engine caches", "Graphics and code caches of the app engine.", btn("Clear", "cache")),
                this.row("Preview copies", "Temporary copies made only for “Open in another app”. Also deleted when the viewer closes and at start-up.", btn("Clear", "previews")),
                this.row("Tuta web data", "Tuta's sign-in and offline data. You will need to sign in to Tuta again.", btn("Clear", "web", "btn danger", "Clear Tuta's data on this computer? You will need to sign in to Tuta again. Your mail stays with Tuta.")),
                this.row("Logs", "Small local diagnostic log (no message content, no addresses).", btn("Clear", "logs")),
                this.row("Reset application data", "Remove all accounts and sign-ins, clear everything and restore defaults.", h("button", {class: "btn danger", on: {click: () => void action("reset-app-data")}}, "Reset…")),
            ),
            h(
                "div",
                {class: "card", style: {"margin-top": "12px"}},
                h("dl", {class: "kv"}, h("dt", null, "Data folder"), h("dd", {class: "mono"}, r.dataDir), h("dt", null, "Installation"), h("dd", null, `${formatBytes(r.installSize)}, not counted`), h("dt", null, "Last measured"), h("dd", null, new Date(r.measuredAt).toLocaleTimeString("en-GB"))),
                h("div", {class: "row"}, h("div", {class: "row-text"}), h("button", {class: "btn ghost", on: {click: () => void action("open-data-folder")}}, icon("folder"), "Open data folder")),
            ),
        );
    }

    // ------------------------------------------------------------------ privacy

    private privacy(): Node[] {
        const linux = this.info.platform === "linux";
        return [
            ...this.header("Privacy & security", "Central Station talks only to your mail providers and, when you ask, to GitHub for updates. It has no analytics, no telemetry, no crash reporting and no AI."),
            this.group(
                null,
                this.row(
                    "Spell checking",
                    linux ? "On Linux, dictionaries are downloaded once from Google's servers (no text is sent). Off by default." : "Uses the operating system's spell checker. Nothing is sent over the network.",
                    this.toggle("spell", this.prefs.privacy.spellcheck, (v) => void this.set({privacy: {spellcheck: v}})),
                ),
            ),
            this.group(
                "Protections always on",
                h(
                    "ul",
                    {class: "bullet-list"},
                    h("li", null, this.info.encryption === "os" ? "Passwords, Google sign-ins and the header cache are encrypted with your system's key store (Windows DPAPI or the Linux Secret Service)." : "No system key store was found, so passwords and sign-ins are kept in memory only and nothing secret is written to disk."),
                    h("li", null, "Gmail is reached with an app password, which you can cancel in your Google Account at any time, or through Google's API if you set up your own client. Central Station never needs your normal Google password."),
                    h("li", null, "Message bodies are cleaned of scripts, forms and trackers, and shown in a locked-down frame that cannot run code or load anything by itself."),
                    h("li", null, "Remote images are blocked until you allow them, and then fetched without cookies."),
                    h("li", null, "Links open in your default browser. Camera, microphone, location and device access are denied."),
                    h("li", null, "Tuta runs in its own isolated session that can only reach Tuta's servers."),
                    h("li", null, "Crash dumps are never uploaded and are deleted at every start."),
                ),
            ),
        ];
    }

    // ------------------------------------------------------------------ about

    private licenceText(): HTMLElement {
        const pre = h("pre", {class: "licence-text"}, "Loading…");
        let loaded = false;
        const details: HTMLDetailsElement = h(
            "details",
            {
                class: "licence",
                on: {
                    toggle: () => {
                        if (!details.open || loaded) return;
                        loaded = true;
                        void invoke<string>("app:licence").then((text) => {
                            pre.textContent = text || `The licence text is not included in this build. Read it at ${REPO_URL}/blob/main/LICENSE`;
                        });
                    },
                },
            },
            h("summary", null, "Full licence text (GNU General Public License v3)"),
            pre,
        );
        return details;
    }

    private about(): Node[] {
        const i = this.info;
        const u = this.prefs.updates;
        return [
            ...this.header("About Central Station", "One window for all your Gmail, IMAP and Tuta accounts."),
            this.group(
                null,
                h(
                    "dl",
                    {class: "kv"},
                    h("dt", null, "Version"),
                    h("dd", null, `${i.version}${i.portable ? " (portable)" : ""}${i.packaged ? "" : " (development)"}`),
                    h("dt", null, "Engine"),
                    h("dd", null, `Electron ${i.electron} · Chromium ${i.chrome}`),
                    h("dt", null, "Platform"),
                    h("dd", null, `${i.platform} ${i.arch}`),
                    h("dt", null, "Data folder"),
                    h("dd", {class: "mono"}, i.dataDir),
                    h("dt", null, "Installed in"),
                    h("dd", {class: "mono"}, i.installDir),
                ),
            ),
            this.group(
                "Updates",
                this.row("Check at every start", "Look for a newer release on GitHub when Central Station starts. You are always asked before anything is installed.", this.toggle("upd-start", u.checkOnStart, (v) => void this.set({updates: {checkOnStart: v}}))),
                u.skipped ? this.row("Skipped version", `You chose to skip ${u.skipped}.`, h("button", {class: "btn ghost", on: {click: () => void this.set({updates: {skipped: ""}})}}, "Undo")) : h("span"),
                this.row("Check now", "Downloads the newest release only if you agree, checks it against the published checksum and starts the installer.", h("button", {class: "btn", on: {click: () => void action("check-updates")}}, "Check now")),
                i.canInstallUpdate
                    ? this.row("Install update from file", "For offline use: choose a CentralStation-Setup file you downloaded yourself. If SHA256SUMS-windows.txt is in the same folder, the installer is verified first.", h("button", {class: "btn", on: {click: () => void action("install-update")}}, "Choose installer…"))
                    : h("span"),
            ),
            this.group(
                "Licences",
                h(
                    "ul",
                    {class: "bullet-list"},
                    h("li", null, "Central Station is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3 or (at your option) any later version."),
                    h("li", null, "It comes with ABSOLUTELY NO WARRANTY, to the extent permitted by law. See sections 15 and 16 of the licence below."),
                    h("li", null, "Built on Electron, ImapFlow, Nodemailer, mailparser, sanitize-html, pdf.js, SheetJS, docx-preview and the Inter typeface. See NOTICE.md for their licences."),
                    h("li", null, "Gmail is a trademark of Google LLC. Tuta is a trademark of Tutao GmbH. Central Station is not affiliated with either."),
                ),
                this.licenceText(),
                this.row("Source code", "The complete source code is on GitHub.", h("button", {class: "btn", on: {click: () => void invoke("app:open-link", REPO_URL)}}, "Open on GitHub")),
            ),
        ];
    }
}
