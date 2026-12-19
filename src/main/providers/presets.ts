/** Server settings for common providers. The user can always edit them. */

import type {ImapPreset} from "../../shared/ipc.js";

/** Gmail over IMAP with an app password: the normal way to add Gmail. Gmail files sent mail itself. */
const GMAIL_PRESET: ImapPreset = {
    id: "gmail",
    name: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    settings: {imapHost: "imap.gmail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecurity: "tls", saveSent: false},
    hint: "Gmail needs an app password (Google Account, with 2-Step Verification on).",
    helpUrl: "https://myaccount.google.com/apppasswords",
};

/** True for Google's own mail servers (gmail.com and Google Workspace addresses). */
export const isGoogleHost = (host: string): boolean => /^imap\.(gmail|googlemail)\.com$/i.test(host);

export const IMAP_PRESETS: ImapPreset[] = [
    GMAIL_PRESET,
    {
        id: "yahoo",
        name: "Yahoo Mail",
        domains: ["yahoo.com", "yahoo.co.uk", "yahoo.fr", "yahoo.de", "ymail.com", "rocketmail.com", "yahoo.ca", "yahoo.com.au"],
        settings: {imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "Yahoo needs an app password: Account security → Generate app password.",
        helpUrl: "https://help.yahoo.com/kb/SLN15241.html",
    },
    {
        id: "aol",
        name: "AOL Mail",
        domains: ["aol.com", "aim.com"],
        settings: {imapHost: "imap.aol.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.aol.com", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "AOL needs an app password from Account security.",
        helpUrl: "https://help.aol.com/articles/Create-and-manage-app-password",
    },
    {
        id: "icloud",
        name: "iCloud Mail",
        domains: ["icloud.com", "me.com", "mac.com"],
        settings: {imapHost: "imap.mail.me.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        hint: "iCloud needs an app-specific password from appleid.apple.com. The user name is the part before @icloud.com.",
        helpUrl: "https://support.apple.com/en-gb/102654",
    },
    {
        id: "gmx",
        name: "GMX",
        domains: ["gmx.com", "gmx.net", "gmx.de", "gmx.co.uk", "gmx.at", "gmx.ch"],
        settings: {imapHost: "imap.gmx.com", imapPort: 993, imapSecurity: "tls", smtpHost: "mail.gmx.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        hint: "Turn on IMAP access in GMX settings first. GMX .net/.de addresses use imap.gmx.net and mail.gmx.net.",
        helpUrl: "https://support.gmx.com/pop-imap/imap/index.html",
    },
    {
        id: "webde",
        name: "WEB.DE",
        domains: ["web.de"],
        settings: {imapHost: "imap.web.de", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.web.de", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        hint: "Turn on IMAP access in WEB.DE settings first.",
        helpUrl: "https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html",
    },
    {
        id: "mailcom",
        name: "mail.com",
        domains: ["mail.com", "email.com", "usa.com", "post.com"],
        settings: {imapHost: "imap.mail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mail.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        hint: "Turn on IMAP access in mail.com settings first.",
        helpUrl: "https://support.mail.com/pop-imap/imap/server.html",
    },
    {
        id: "fastmail",
        name: "Fastmail",
        domains: ["fastmail.com", "fastmail.fm", "fastmail.co.uk", "messagingengine.com"],
        settings: {imapHost: "imap.fastmail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.fastmail.com", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "Fastmail needs an app password (Settings → Privacy & Security → App passwords).",
        helpUrl: "https://www.fastmail.help/hc/en-us/articles/1500000278342",
    },
    {
        id: "zoho",
        name: "Zoho Mail",
        domains: ["zoho.com", "zohomail.com", "zohomail.eu", "zoho.eu"],
        settings: {imapHost: "imap.zoho.eu", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.zoho.eu", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "Enable IMAP in Zoho settings. Accounts outside the EU use imap.zoho.com and smtp.zoho.com.",
        helpUrl: "https://www.zoho.com/mail/help/imap-access.html",
    },
    {
        id: "posteo",
        name: "Posteo",
        domains: ["posteo.de", "posteo.net", "posteo.eu", "posteo.uk"],
        settings: {imapHost: "posteo.de", imapPort: 993, imapSecurity: "tls", smtpHost: "posteo.de", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "",
        helpUrl: "https://posteo.de/en/help/how-do-i-set-up-posteo-in-an-email-client-pop3-imap-and-smtp",
    },
    {
        id: "mailbox",
        name: "mailbox.org",
        domains: ["mailbox.org"],
        settings: {imapHost: "imap.mailbox.org", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mailbox.org", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        hint: "",
        helpUrl: "https://kb.mailbox.org/en/private/e-mail-article/mail-client-settings",
    },
];

export const presetForEmail = (email: string): ImapPreset | null => {
    const domain = email.split("@")[1]?.toLowerCase() ?? "";
    return IMAP_PRESETS.find((p) => p.domains.includes(domain)) ?? null;
};
