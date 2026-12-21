/** The "Add account" panel: choose Gmail or Other mail, then follow the steps on screen. */

import type {AddImapRequest, GoogleClientInfo, ImapPreset, ImapSettings} from "../shared/ipc.js";
import {isEmail, WEB_SERVICE_NAMES, type AccountInfo, type WebService} from "../shared/mail.js";
import {action, errorText, h, icon, iconButton, invoke, modal} from "./dom.js";
import type {IconName} from "./icons.js";

const GOOGLE_GUIDE_URL = "https://github.com/JurgenLeitner/central-station/blob/main/docs/GOOGLE_SETUP.md#advanced-google-sign-in";
const APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords";
const TWO_STEP_URL = "https://myaccount.google.com/signinoptions/twosv";
/** Microsoft only lets mail apps in through its own sign-in, which Central Station does not have. */
const MICROSOFT = /^(outlook|hotmail|live|msn)\./;

type Step = Array<Node | string>;

const linkButton = (label: string, url: string): HTMLElement =>
    h("button", {class: "btn", type: "button", on: {click: () => void invoke("app:open-link", url)}}, icon("external"), label);

const field = (label: string, input: HTMLElement): HTMLElement => h("label", {class: "field"}, h("span", null, label), input);

const textInput = (props: Record<string, unknown> = {}): HTMLInputElement => h("input", {class: "text-input", autocomplete: "off", spellcheck: "false", ...props});

const CLOUD = "https://console.cloud.google.com";
/** A row of buttons that open pages in the browser. */
const links = (...items: [string, string][]): HTMLElement => h("div", {class: "btn-row"}, ...items.map(([label, url]) => linkButton(label, url)));
const stepList = (...steps: Step[]): HTMLElement => h("ol", {class: "guide"}, ...steps.map((s) => h("li", null, h("div", null, ...s))));

/** How to get a Gmail app password. Also shown when an account needs a new sign-in. */
export const gmailSteps = (): HTMLElement =>
    h(
        "div",
        null,
        stepList(
            ["Turn on 2-Step Verification for your Google account. Skip this if it is already on.", linkButton("Open 2-Step Verification", TWO_STEP_URL)],
            ["Create an app password: type a name such as Central Station, press Create and copy the 16 letters.", linkButton("Open app passwords", APP_PASSWORDS_URL)],
            ["Paste the 16 letters below."],
        ),
        h(
            "details",
            {class: "more"},
            h("summary", null, "Google says app passwords are not available?"),
            h("p", null, "2-Step Verification is still off or uses only security keys, the account is in Google's Advanced Protection, or a work or school administrator has turned app passwords off. If you can't change that, use the Advanced set-up."),
        ),
    );

type View = {title: string; back?: () => void; body: Node; submit?: {label: string; run: () => Promise<void>}; extra?: HTMLElement};

export class AddAccountPanel {
    private overlay: HTMLElement | null = null;
    private presets: ImapPreset[] = [];
    /** Bumped on every screen change, so a slow answer cannot write into a later screen. */
    private screen = 0;

    constructor(
        private readonly onAdded: () => void | Promise<void>,
        private readonly onWebsite: (accountId: string) => void,
    ) {}

    async open(): Promise<void> {
        if (this.overlay) return;
        if (!this.presets.length) this.presets = await invoke<ImapPreset[]>("accounts:presets");
        this.overlay = h("div", {class: "modal-overlay"});
        document.body.append(this.overlay);
        document.addEventListener("keydown", this.onKey, true);
        this.choose();
    }

    private close(): void {
        this.screen++;
        this.overlay?.remove();
        this.overlay = null;
        document.removeEventListener("keydown", this.onKey, true);
    }

    private readonly onKey = (e: KeyboardEvent): void => {
        // A question on top of the panel handles its own Escape.
        if (e.key !== "Escape" || [...document.querySelectorAll(".modal-overlay")].at(-1) !== this.overlay) return;
        e.preventDefault();
        e.stopPropagation();
        this.close();
    };

    // Clicking beside the panel does not close it: people come back here from their browser with a half-filled form.
    private show(view: View): void {
        if (!this.overlay) return;
        const screen = ++this.screen;
        let primary: HTMLButtonElement | null = null;
        if (view.submit) {
            const {label, run} = view.submit;
            const button = h("button", {class: "btn primary"}, label);
            button.addEventListener("click", () => {
                button.disabled = true;
                void run()
                    .catch((e) => this.screen === screen && this.say(errorText(e), "form-error"))
                    .finally(() => (button.disabled = false));
            });
            primary = button;
        }
        const dialog = h(
            "div",
            {class: "modal add-account", role: "dialog", "aria-modal": "true", "aria-label": view.title},
            h(
                "div",
                {class: "add-head"},
                view.back ? iconButton("chevronLeft", "Back", view.back) : null,
                h("h2", {class: "modal-title"}, view.title),
                iconButton("close", "Close", () => this.close()),
            ),
            h("div", {class: "modal-body"}, view.body),
            h("div", {class: "form-status", role: "status"}),
            primary ? h("div", {class: "modal-actions"}, view.extra, primary) : null,
        );
        dialog.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) primary?.click();
        });
        this.overlay.replaceChildren(dialog);
        (dialog.querySelector("input, .choice") as HTMLElement | null)?.focus({preventScroll: true});
    }

    private say(text: string, kind: "form-error" | "form-ok" | "form-busy"): void {
        const el = this.overlay?.querySelector(".form-status");
        if (!el) return;
        el.className = `form-status ${kind}`;
        el.textContent = text;
    }

    private async added(): Promise<void> {
        this.close();
        await this.onAdded();
    }

    // ------------------------------------------------------------------ first screen

    private choose(): void {
        const choice = (name: IconName, title: string, text: string, run: () => void) =>
            h("button", {class: "choice", on: {click: run}}, icon(name), h("span", null, h("strong", null, title), h("small", null, text)), icon("chevronRight"));
        this.show({
            title: "Add account",
            body: h(
                "div",
                {class: "choices"},
                choice("brand", "Gmail", "gmail.com and Google Workspace addresses", () => this.gmail()),
                choice("inbox", "Other mail", "Yahoo, iCloud, GMX, Fastmail, Tuta, your own domain and more", () => this.other()),
            ),
        });
    }

    // ------------------------------------------------------------------ Gmail

    private gmailTabs(current: "simple" | "advanced"): HTMLElement {
        const tab = (id: "simple" | "advanced", label: string, run: () => void) => h("button", {role: "radio", "aria-checked": String(id === current), on: {click: () => id !== current && run()}}, label);
        return h(
            "div",
            {class: "segmented add-tabs", role: "radiogroup", "aria-label": "How to connect"},
            tab("simple", "Simple setup", () => this.gmail()),
            tab("advanced", "Advanced (Google sign-in)", () => void this.gmailAdvanced()),
        );
    }

    /** Address and app password; everything else is filled in. */
    private gmail(): void {
        const email = textInput({type: "email", placeholder: "you@gmail.com"});
        const password = textInput({type: "password", placeholder: "16 letters"});
        const name = textInput({placeholder: "Your name as recipients see it"});
        this.show({
            title: "Add Gmail",
            back: () => this.choose(),
            body: h("div", null, this.gmailTabs("simple"), gmailSteps(), field("Gmail address", email), field("App password", password), field("Your name (optional)", name)),
            submit: {
                label: "Connect",
                run: async () => {
                    const address = email.value.trim();
                    if (!isEmail(address)) throw new Error("Enter a valid e-mail address.");
                    if (password.value.replace(/\s/g, "").length !== 16) throw new Error("An app password has 16 letters. Your normal Google password does not work here.");
                    const preset = this.presets.find((p) => p.id === "gmail")!;
                    const req: AddImapRequest = {email: address, name: name.value.trim(), password: password.value, settings: {...preset.settings, username: address, folders: {sent: "", drafts: "", trash: ""}}};
                    this.say(`Connecting ${address}…`, "form-busy");
                    await invoke<AccountInfo>("accounts:add-imap", req);
                    await this.added();
                },
            },
        });
    }

    /** Gmail API with the user's own Google Cloud client. */
    private async gmailAdvanced(change = false): Promise<void> {
        const google = await invoke<GoogleClientInfo>("google:get-client");
        const ready = google.configured && !change;
        const id = textInput({value: google.clientId, placeholder: "1234567890-abc.apps.googleusercontent.com"});
        const secret = textInput({type: "password", placeholder: "GOCSPX-…"});
        const setUp = h(
            "div",
            null,
            h("p", null, "For when you don't want an app password, or can't have one. You sign in on Google's own page, through a free Google Cloud project that belongs to you. Setting it up is more work, but you only do it once."),
            stepList(
                ["Sign in to Google Cloud and create a project. Any name works, for example Central Station. Already have one? Pick it in the project list at the top of the page instead.", links(["Create project", `${CLOUD}/projectcreate`])],
                ["Turn on the Gmail API: check that your project's name shows at the top, then press Enable.", links(["Gmail API", `${CLOUD}/apis/library/gmail.googleapis.com`])],
                [
                    "Set up Google's sign-in screen. If Google shows Get started, press it first. Branding: an app name and your e-mail. Audience: External, and add your Gmail address as a test user. Data access: Add or remove scopes, then add https://mail.google.com/.",
                    links(["Branding", `${CLOUD}/auth/branding`], ["Audience", `${CLOUD}/auth/audience`], ["Data access", `${CLOUD}/auth/scopes`]),
                ],
                ["On the Audience page, press Publish app. Otherwise Google signs you out every 7 days.", links(["Audience", `${CLOUD}/auth/audience`])],
                ["Create a client: type Desktop app, any name. Paste its Client ID and Client secret below.", links(["Create client", `${CLOUD}/auth/clients/create`], ["Detailed guide", GOOGLE_GUIDE_URL])],
            ),
            field("Client ID", id),
            field("Client secret", secret),
        );
        const saved = h(
            "div",
            null,
            h("p", null, "Your Google Cloud client is set up. Press the button, choose the Gmail account in your browser and allow access."),
            h(
                "div",
                {class: "client-row"},
                h("code", null, google.clientId),
                h("button", {class: "btn", type: "button", on: {click: () => void this.gmailAdvanced(true)}}, "Change"),
                h("button", {class: "btn danger", type: "button", on: {click: () => void this.removeClient()}}, "Remove"),
            ),
        );
        this.show({
            title: "Add Gmail",
            back: () => this.choose(),
            body: h("div", null, this.gmailTabs("advanced"), ready ? saved : setUp),
            submit: {
                label: "Continue with Google",
                run: async () => {
                    if (!ready) await invoke("google:set-client", id.value, secret.value);
                    this.say("Choose the account in the browser window that just opened and allow access, then come back here.", "form-busy");
                    await invoke<AccountInfo>("accounts:add-gmail");
                    await this.added();
                },
            },
        });
    }

    private async removeClient(): Promise<void> {
        const r = await modal("Remove Google client?", "Gmail accounts added with Google sign-in will stop syncing until you add a client again.", [
            {label: "Cancel", value: "no"},
            {label: "Remove", value: "yes", danger: true},
        ]);
        if (r !== "yes") return;
        await invoke("google:set-client", "", "");
        await this.gmailAdvanced();
    }

    // ------------------------------------------------------------------ other mail

    private other(): void {
        // Some providers have separate servers per country; they share one button and the address decides.
        const names = new Set<string>();
        const shown = this.presets.filter((p) => p.id !== "gmail" && !names.has(p.name) && names.add(p.name));
        const tile = (label: string, run: () => void, small = "") =>
            h("button", {class: `choice tile ${small ? "wide" : ""}`, on: {click: run}}, h("span", null, h("strong", null, label), small ? h("small", null, small) : null));
        this.show({
            title: "Other mail",
            back: () => this.choose(),
            body: h(
                "div",
                {class: "choices tiles"},
                ...shown.map((p) => tile(p.name, () => this.imap(p))),
                tile("Another provider", () => this.imap(null), "Your own domain, work, school or any other address"),
                tile("Tuta", () => this.website("tuta"), "Opens Tuta's website inside the app"),
                tile("Yahoo website", () => this.website("yahoo"), "If Yahoo gives you no app password"),
            ),
        });
    }

    /** A provider's own website inside the app, for services that do not let other mail apps in. */
    private website(service: WebService): void {
        const name = WEB_SERVICE_NAMES[service];
        const label = textInput({value: name});
        const why =
            service === "tuta"
                ? "Tuta encrypts mail in its own way and does not let other mail apps connect. Central Station shows Tuta's own website instead, so your Tuta mail looks different from your other accounts."
                : "For when Yahoo gives you no app password. Central Station shows Yahoo's own website, so your Yahoo mail looks different from your other accounts and is not in the app's message list.";
        const signIn =
            service === "tuta"
                ? "Press Open Tuta and sign in on Tuta's page with your normal Tuta password."
                : "Press Open Yahoo and sign in on Yahoo's page with your normal Yahoo password. Its Sign in with Google button does not work here.";
        this.show({
            title: service === "tuta" ? "Add Tuta" : "Add Yahoo website",
            back: () => this.other(),
            body: h("div", null, h("p", null, why), stepList(["Choose a name for the accounts column."], [signIn]), field("Name in the accounts column", label)),
            submit: {
                label: `Open ${name}`,
                run: async () => {
                    const added = await invoke<AccountInfo>("accounts:add-web", service, label.value.trim());
                    await this.added();
                    await action("close-settings");
                    this.onWebsite(added.id);
                },
            },
        });
    }

    private imap(chosen: ImapPreset | null): void {
        const email = textInput({type: "email", placeholder: chosen ? `you@${chosen.domains[0]}` : "you@example.com"});
        const name = textInput({placeholder: "Your name as recipients see it"});
        const password = textInput({type: "password"});
        const security = () => h("select", {class: "text-input"}, h("option", {value: "tls"}, "SSL/TLS"), h("option", {value: "starttls"}, "STARTTLS"));
        const imapHost = textInput({placeholder: "imap.example.com"});
        const imapPort = textInput({type: "number"});
        const imapSec = security();
        const smtpHost = textInput({placeholder: "smtp.example.com"});
        const smtpPort = textInput({type: "number"});
        const smtpSec = security();
        const username = textInput({placeholder: "Usually your full address"});
        const saveSent = h("input", {type: "checkbox", checked: true});
        const fSent = textInput({placeholder: "Automatic"});
        const fDrafts = textInput({placeholder: "Automatic"});
        const fTrash = textInput({placeholder: "Automatic"});
        const guide = h("div");
        let serversTouched = false;
        let userTouched = false;

        const fill = (p: ImapPreset | null) => {
            const steps: Step[] = p
                ? p.steps.map((s, i) => (i === 0 && p.openUrl ? [s, linkButton(p.openLabel, p.openUrl)] : [s]))
                : [
                      ["Find out whether your provider wants an app password for mail apps. It usually does if you sign in with a second step."],
                      ["Enter your address and that password, or your normal one. The servers are guessed from your address; if connecting fails, compare them with your provider's help page under Server settings."],
                  ];
            const noPassword =
                p?.id === "yahoo"
                    ? h(
                          "details",
                          {class: "more"},
                          h("summary", null, "No Create app password button?"),
                          h("p", null, "Yahoo does not offer app passwords to every account. Look in the browser you normally use for Yahoo, not in a private window. If the button is still missing, use Yahoo's website inside Central Station instead."),
                          h("button", {class: "btn", type: "button", on: {click: () => this.website("yahoo")}}, icon("globe"), "Use Yahoo's website"),
                      )
                    : "";
            guide.replaceChildren(stepList(...steps), noPassword, p?.helpUrl ? h("p", null, linkButton(`${p.name} help page`, p.helpUrl)) : "");
            if (serversTouched) return;
            const domain = email.value.trim().toLowerCase().split("@")[1] ?? "";
            const s: ImapPreset["settings"] = p?.settings ?? {imapHost: domain && `imap.${domain}`, imapPort: 993, imapSecurity: "tls", smtpHost: domain && `smtp.${domain}`, smtpPort: 465, smtpSecurity: "tls", saveSent: true};
            imapHost.value = s.imapHost;
            imapPort.value = String(s.imapPort);
            imapSec.value = s.imapSecurity;
            smtpHost.value = s.smtpHost;
            smtpPort.value = String(s.smtpPort);
            smtpSec.value = s.smtpSecurity;
            saveSent.checked = s.saveSent;
        };
        let filledFor = "";
        const onEmail = () => {
            const address = email.value.trim();
            if (address === filledFor) return;
            filledFor = address;
            if (!userTouched) username.value = address;
            const domain = address.toLowerCase().split("@")[1] ?? "";
            fill(this.presets.find((p) => p.domains.includes(domain)) ?? chosen);
        };
        const request = (): AddImapRequest => {
            onEmail();
            const address = email.value.trim();
            if (!isEmail(address)) throw new Error("Enter a valid e-mail address.");
            if (MICROSOFT.test(address.split("@")[1]!.toLowerCase())) throw new Error("Outlook.com, Hotmail and Microsoft 365 don't let mail apps sign in with a password, so Central Station can't add them.");
            if (!password.value) throw new Error("Enter the password or app password.");
            const settings: ImapSettings = {
                imapHost: imapHost.value.trim(),
                imapPort: Number(imapPort.value) || 993,
                imapSecurity: imapSec.value as "tls" | "starttls",
                smtpHost: smtpHost.value.trim(),
                smtpPort: Number(smtpPort.value) || 465,
                smtpSecurity: smtpSec.value as "tls" | "starttls",
                username: username.value.trim() || address,
                saveSent: saveSent.checked,
                folders: {sent: fSent.value.trim(), drafts: fDrafts.value.trim(), trash: fTrash.value.trim()},
            };
            return {email: address, name: name.value.trim(), password: password.value, settings};
        };
        email.addEventListener("change", onEmail);
        username.addEventListener("input", () => (userTouched = true));
        for (const el of [imapHost, imapPort, imapSec, smtpHost, smtpPort, smtpSec, saveSent]) el.addEventListener("input", () => (serversTouched = true));

        const server = (label: string, host: HTMLElement, port: HTMLElement, sec: HTMLElement) => h("div", {class: "form-grid"}, field(label, host), field("Port", port), field("Security", sec));
        const servers = h(
            "details",
            {class: "more"},
            h("summary", null, "Server settings"),
            server("Incoming (IMAP) server", imapHost, imapPort, imapSec),
            server("Outgoing (SMTP) server", smtpHost, smtpPort, smtpSec),
            field("User name", username),
            h("label", {class: "field check"}, saveSent, h("span", null, "Save a copy of sent mail in the Sent folder (turn off if the server does it itself)")),
            h("div", {class: "form-grid thirds"}, field("Sent folder", fSent), field("Drafts folder", fDrafts), field("Trash folder", fTrash)),
        );

        const test = h("button", {class: "btn"}, "Test connection");
        test.addEventListener("click", () => {
            const screen = this.screen;
            const say = (text: string, kind: "form-error" | "form-ok" | "form-busy") => {
                if (this.screen === screen) this.say(text, kind);
            };
            const run = async () => {
                const req = request();
                say("Testing…", "form-busy");
                await invoke("accounts:test-imap", req);
                say("Connected to both servers.", "form-ok");
            };
            test.disabled = true;
            void run()
                .catch((e) => say(errorText(e), "form-error"))
                .finally(() => (test.disabled = false));
        });

        fill(chosen);
        this.show({
            title: chosen ? `Add ${chosen.name}` : "Add another provider",
            back: () => this.other(),
            body: h("div", null, guide, field("E-mail address", email), field("Password or app password", password), field("Your name (optional)", name), servers),
            extra: test,
            submit: {
                label: "Connect",
                run: async () => {
                    const req = request();
                    this.say(`Connecting ${req.email}…`, "form-busy");
                    try {
                        await invoke<AccountInfo>("accounts:add-imap", req);
                    } catch (e) {
                        if (!chosen) servers.open = true;
                        throw e;
                    }
                    await this.added();
                },
            },
        });
    }
}
