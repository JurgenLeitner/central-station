/** Server settings for common providers. The user can always edit them. */

import type {ImapPreset} from "../../shared/ipc.js";

/** Gmail over IMAP with an app password: the normal way to add Gmail. Gmail files sent mail itself. */
const GMAIL_PRESET: ImapPreset = {
    id: "gmail",
    name: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    settings: {imapHost: "imap.gmail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecurity: "tls", saveSent: false},
    steps: [
        "Turn on 2-Step Verification, then create an app password and copy the 16 letters.",
        "Paste it below together with your address.",
    ],
    openUrl: "https://myaccount.google.com/apppasswords",
    openLabel: "Open app passwords",
    helpUrl: "",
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
        steps: [
            "Sign in to Yahoo's Account Security page, in a browser you already use for Yahoo.",
            "Under External connections press Create app password, type Central Station and copy the password.",
            "Paste it below together with your address.",
        ],
        openUrl: "https://login.yahoo.com/account/security",
        openLabel: "Open Account Security",
        helpUrl: "https://help.yahoo.com/kb/SLN15241.html",
    },
    {
        id: "aol",
        name: "AOL Mail",
        domains: ["aol.com", "aim.com"],
        settings: {imapHost: "imap.aol.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.aol.com", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        steps: [
            "Sign in to AOL's Account Security page.",
            "Press Create app password, type Central Station and copy the password.",
            "Paste it below together with your address.",
        ],
        openUrl: "https://login.aol.com/account/security",
        openLabel: "Open Account Security",
        helpUrl: "https://help.aol.com/articles/Create-and-manage-app-password",
    },
    {
        id: "icloud",
        name: "iCloud Mail",
        domains: ["icloud.com", "me.com", "mac.com"],
        settings: {imapHost: "imap.mail.me.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        steps: [
            "Sign in to your Apple Account. Two-factor authentication must be on.",
            "Under Sign-In and Security choose App-Specific Passwords, generate one and copy it.",
            "Paste it below together with your iCloud Mail address.",
        ],
        openUrl: "https://account.apple.com/",
        openLabel: "Open Apple Account",
        helpUrl: "https://support.apple.com/en-gb/102654",
    },
    {
        id: "gmx",
        name: "GMX",
        domains: ["gmx.com", "gmx.co.uk", "gmx.us"],
        settings: {imapHost: "imap.gmx.com", imapPort: 993, imapSecurity: "tls", smtpHost: "mail.gmx.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        steps: [
            "Sign in to GMX on the web. In the Email tab open Settings, then POP3 & IMAP.",
            "Tick Enable access to this account via POP3 and IMAP and press Save.",
            "Enter your address and your GMX password below.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://support.gmx.com/pop-imap/imap/index.html",
    },
    {
        id: "gmxnet",
        name: "GMX",
        domains: ["gmx.net", "gmx.de", "gmx.at", "gmx.ch"],
        settings: {imapHost: "imap.gmx.net", imapPort: 993, imapSecurity: "tls", smtpHost: "mail.gmx.net", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        steps: [
            "Sign in to GMX on the web. In the Email tab open Settings, then POP3 & IMAP.",
            "Tick Enable access to this account via POP3 and IMAP and press Save.",
            "Enter your address and your GMX password below.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://support.gmx.com/pop-imap/imap/index.html",
    },
    {
        id: "webde",
        name: "WEB.DE",
        domains: ["web.de"],
        settings: {imapHost: "imap.web.de", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.web.de", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        steps: [
            "Sign in to WEB.DE on the web and open E-Mail-Einstellungen, then POP3/IMAP.",
            "Set the switch to POP3- und IMAP-Zugriff erlauben and save.",
            "Enter your address and your WEB.DE password below.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html",
    },
    {
        id: "mailcom",
        name: "mail.com",
        domains: ["mail.com", "email.com", "usa.com", "post.com"],
        settings: {imapHost: "imap.mail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mail.com", smtpPort: 587, smtpSecurity: "starttls", saveSent: true},
        steps: [
            "mail.com only offers this with its paid Premium plan.",
            "Sign in to mail.com on the web. In the Email tab open Settings, then POP3 & IMAP.",
            "Tick Enable access to this account via POP3 and IMAP and press Save.",
            "Enter your address and your mail.com password below.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://support.mail.com/pop-imap/imap/server.html",
    },
    {
        id: "fastmail",
        name: "Fastmail",
        domains: ["fastmail.com", "fastmail.fm", "fastmail.co.uk", "messagingengine.com"],
        settings: {imapHost: "imap.fastmail.com", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.fastmail.com", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        steps: [
            "In Fastmail open Settings, Privacy & Security, then Manage app passwords and access. Basic plans don't include this.",
            "Press New app password, keep the access that includes Mail, and copy the password.",
            "Paste it below together with your address.",
        ],
        openUrl: "https://app.fastmail.com/settings/security",
        openLabel: "Open Fastmail settings",
        helpUrl: "https://www.fastmail.help/hc/en-us/articles/1500000278342",
    },
    {
        id: "zoho",
        name: "Zoho Mail",
        domains: ["zoho.com", "zohomail.com", "zohomail.eu", "zoho.eu"],
        settings: {imapHost: "imap.zoho.eu", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.zoho.eu", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        steps: [
            "Sign in to Zoho Mail on the web and turn on IMAP access in its settings.",
            "If you use two-factor sign-in, also create an application-specific password.",
            "Enter your address and password below. If your account is not in Zoho's EU data centre, change .eu to .com under Server settings.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://www.zoho.com/mail/help/imap-access.html",
    },
    {
        id: "posteo",
        name: "Posteo",
        domains: ["posteo.de", "posteo.net", "posteo.eu", "posteo.uk"],
        settings: {imapHost: "posteo.de", imapPort: 993, imapSecurity: "tls", smtpHost: "posteo.de", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        steps: [
            "Sign in to Posteo on the web and create an app password in its settings.",
            "Paste it below together with your address.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://posteo.de/en/help/how-do-i-set-up-posteo-in-an-email-client-pop3-imap-and-smtp",
    },
    {
        id: "mailbox",
        name: "mailbox.org",
        domains: ["mailbox.org"],
        settings: {imapHost: "imap.mailbox.org", imapPort: 993, imapSecurity: "tls", smtpHost: "smtp.mailbox.org", smtpPort: 465, smtpSecurity: "tls", saveSent: true},
        steps: [
            "If you use two-factor sign-in at mailbox.org, create an application password for e-mail there.",
            "Enter your address and that password, or your normal one if you don't use two-factor sign-in.",
        ],
        openUrl: "",
        openLabel: "",
        helpUrl: "https://kb.mailbox.org/en/private/security-and-privacy/application-passwords-for-external-programs/",
    },
];

export const presetForEmail = (email: string): ImapPreset | null => {
    const domain = email.split("@")[1]?.toLowerCase() ?? "";
    return IMAP_PRESETS.find((p) => p.domains.includes(domain)) ?? null;
};

/** Pages the Add account panel may open. */
export const isPresetLink = (url: string): boolean => IMAP_PRESETS.some((p) => url !== "" && (url === p.openUrl || url === p.helpUrl));
