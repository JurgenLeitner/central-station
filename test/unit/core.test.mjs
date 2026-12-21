// Unit tests for the main-process and shared logic (compiled modules in dist/).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {test} from "node:test";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..", "..");
const dist = path.join(root, "dist");
const load = (p) => require(path.join(dist, p));

const {INVOKE_CHANNELS, EVENT_CHANNELS} = load("shared/ipc.js");
const {parseRecipients, prefixSubject, formatAddress, isEmail} = load("shared/mail.js");
const {defaultPrefs, sanitizePrefs, mergePrefs} = load("shared/prefs.js");
const {THEMES, THEME_IDS, contrastRatio, resolveTokens} = load("shared/themes.js");
const {cleanHtml, pageFor, MAIL_CSP} = load("main/render.js");
const {parseMessage, buildMessage} = load("main/mime.js");
const {replyData, mailtoData, newMessage} = load("main/compose-data.js");
const {summaryFromGmail, GmailProvider, SLOW_DOWN_WAITS} = load("main/providers/gmail.js");
const {MailService} = load("main/mail-service.js");
const {hasAttachment} = load("main/providers/imap.js");
const {IMAP_PRESETS, isPresetLink} = load("main/providers/presets.js");
const {parseAddressHeader} = load("main/addresses.js");
const {signInWithGoogle, GOOGLE_TOKEN_URL} = load("main/oauth.js");
const {unreadFromTitle} = load("main/webaccounts.js");
const {isNewerVersion, parseRelease, parseSums} = load("main/updater.js");
const {decideWebRequest} = load("main/network.js");

// ------------------------------------------------------------------ IPC contract

test("preload allow-list matches the IPC contract", () => {
    const preload = fs.readFileSync(path.join(root, "src", "preload", "shell.ts"), "utf8");
    for (const c of [...INVOKE_CHANNELS, ...EVENT_CHANNELS]) assert.ok(preload.includes(`"${c}"`), `preload is missing ${c}`);
    const listed = [...preload.matchAll(/"([a-z]+:[a-z-]+)"/g)].map((m) => m[1]);
    for (const c of listed) assert.ok(INVOKE_CHANNELS.includes(c) || EVENT_CHANNELS.includes(c), `preload exposes unknown channel ${c}`);
});

test("renderers only call channels that exist", () => {
    const dir = path.join(root, "src", "renderer");
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
        const src = fs.readFileSync(path.join(dir, f), "utf8");
        for (const m of src.matchAll(/invoke(?:<[^>]*>)?\("([a-z]+:[a-z-]+)"/g)) assert.ok(INVOKE_CHANNELS.includes(m[1]), `${f} calls unknown channel ${m[1]}`);
    }
});

// ------------------------------------------------------------------ addresses

test("parseRecipients splits, validates and keeps names", () => {
    const r = parseRecipients(`Ann Example <ann@example.com>, bob@example.org; "Smith, Jo" <jo@example.net>, not-an-address`);
    assert.deepEqual(
        r.list.map((a) => a.address),
        ["ann@example.com", "bob@example.org", "jo@example.net"],
    );
    assert.equal(r.list[2].name, "Smith, Jo");
    assert.deepEqual(r.invalid, ["not-an-address"]);
    assert.deepEqual(parseRecipients("").list, []);
    assert.ok(isEmail("a@b.co"));
    assert.ok(!isEmail("a@b"));
    assert.equal(formatAddress({name: "Ann", address: "ann@example.com"}), "Ann <ann@example.com>");
});

test("prefixSubject does not stack prefixes", () => {
    assert.equal(prefixSubject("Re", "Hello"), "Re: Hello");
    assert.match(prefixSubject("Re", "RE: Hello"), /^re: hello$/i);
    assert.match(prefixSubject("Fwd", "Fw: Hello"), /^fwd?: hello$/i);
    assert.equal(prefixSubject("Fwd", ""), "Fwd: ");
});

test("parseAddressHeader reads Gmail headers", () => {
    assert.deepEqual(parseAddressHeader(`"Doe, Jane" <jane@example.com>, x@example.org`), [
        {name: "Doe, Jane", address: "jane@example.com"},
        {name: "", address: "x@example.org"},
    ]);
});

// ------------------------------------------------------------------ preferences & themes

test("preferences are sanitised and merged", () => {
    const d = defaultPrefs();
    assert.equal(THEMES[d.appearance.theme].name, "Porcelain");
    assert.equal(d.updates.checkOnStart, true);
    assert.equal(d.reading.remoteImages, "ask");
    const bad = sanitizePrefs({appearance: {uiScale: 99, theme: "nope"}, storage: {allowanceMB: -5}, layout: {expanded: [1, "a"]}});
    assert.ok(bad.appearance.uiScale <= 1.5);
    assert.equal(bad.appearance.theme, d.appearance.theme);
    assert.ok(bad.storage.allowanceMB >= 50);
    const m = mergePrefs(d, {reading: {markReadAfter: 3}, sync: {intervalMinutes: 5}});
    assert.equal(m.reading.markReadAfter, 3);
    assert.equal(m.sync.intervalMinutes, 5);
    assert.equal(m.reading.remoteImages, "ask");
});

test("every theme has readable text", () => {
    for (const id of THEME_IDS) {
        const t = resolveTokens(id, null);
        for (const bg of ["reader", "list", "sidebar", "elevated"]) assert.ok(contrastRatio(t.text, t[bg]) >= 7, `${id}: text on ${bg}`);
        assert.ok(contrastRatio(t.textWeak, t.reader) >= 4.5, `${id}: weak text`);
        assert.ok(contrastRatio(t.accentText, t.accent) >= 4.5, `${id}: accent text`);
        assert.ok(THEMES[id].name);
    }
});

// ------------------------------------------------------------------ message bodies

test("cleanHtml strips scripts, handlers and remote images", () => {
    const r = cleanHtml(
        `<p onclick="x()">Hi<script>alert(1)</script></p><img src="https://tracker.example/p.gif"><img src="data:image/png;base64,AAAA"><a href="javascript:alert(1)">x</a><a href="https://example.com">ok</a><iframe src="https://evil"></iframe><form action="https://evil"><input></form>`,
        false,
    );
    assert.doesNotMatch(r.html, /<script|onclick|href="javascript:|<iframe|<form|<input/i);
    assert.doesNotMatch(r.html, /tracker\.example/);
    assert.match(r.html, /data:image\/png/);
    assert.match(r.html, /href="https:\/\/example.com"/);
    assert.equal(r.blocked, 1);
    assert.deepEqual(r.remote, []);
    const allowed = cleanHtml(`<img src="https://img.example/a.png"><img src="https://img.example/b.png">`, true);
    assert.deepEqual(allowed.remote, ["https://img.example/a.png", "https://img.example/b.png"]);
    assert.doesNotMatch(allowed.html, /img\.example/, "remote images are inlined by the app, never loaded by the page");
});

test("mail pages cannot load remote resources even from CSS", () => {
    const img = MAIL_CSP.split(";").map((s) => s.trim()).find((s) => s.startsWith("img-src"));
    assert.equal(img, "img-src data:");
    assert.match(MAIL_CSP, /font-src data:/);
    assert.match(MAIL_CSP, /frame-ancestors cstation:\/\/app/);
});

test("mail pages are locked down", () => {
    assert.match(MAIL_CSP, /default-src 'none'/);
    assert.match(MAIL_CSP, /script-src 'none'/);
    const page = pageFor("<p>hello</p>", false, {mode: "dark", text: "#eee", background: "#111", link: "#8af"});
    assert.match(page, /name="referrer" content="no-referrer"/);
    assert.match(page, /background:#111/);
    assert.match(pageFor("<p>x</p>", true, {mode: "dark", text: "#eee", background: "#111", link: "#8af"}), /background:#ffffff/, "HTML mail stays on white paper");
});

test("parseMessage reads HTML, text and attachments; buildMessage round-trips", async () => {
    const data = {
        accountId: "a",
        to: "Ann <ann@example.com>",
        cc: "",
        bcc: "secret@example.com",
        subject: "Grüße & more",
        html: "<p>Hello <b>Ann</b></p>",
        text: "Hello Ann",
        plain: false,
        attachments: [{name: "report.pdf", mime: "application/pdf", data: new Uint8Array([37, 80, 68, 70])}],
        inReplyTo: "<orig@example.com>",
        references: ["<root@example.com>", "<orig@example.com>"],
        draftId: null,
    };
    const sent = await buildMessage(data, {name: "Me", address: "me@example.com"}, false);
    assert.deepEqual(sent.recipients.sort(), ["ann@example.com", "secret@example.com"]);
    assert.doesNotMatch(sent.raw.toString(), /^Bcc:/im);
    const draft = await buildMessage(data, {name: "Me", address: "me@example.com"}, true);
    assert.match(draft.raw.toString(), /^Bcc:/im);
    const p = await parseMessage(sent.raw);
    assert.equal(p.subject, "Grüße & more");
    assert.equal(p.from[0].address, "me@example.com");
    assert.match(p.html, /<b>Ann<\/b>/);
    assert.equal(p.attachments.length, 1);
    assert.equal(p.attachments[0].name, "report.pdf");
    assert.equal(p.inReplyTo, "<orig@example.com>");
});

test("replies quote the original and address the right people", async () => {
    const raw = Buffer.from(
        "From: Bob <bob@example.com>\r\nTo: me@example.com, carol@example.com\r\nCc: dan@example.com\r\nSubject: Plans\r\nMessage-ID: <m1@example.com>\r\nDate: Thu, 17 Dec 2026 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nSee you at <noon> & later\r\n",
    );
    const msg = await parseMessage(raw);
    msg.quoteHtml = "<p>See you at &lt;noon&gt; &amp; later</p>";
    const r = replyData("reply", "a", "me@example.com", "Sig", msg);
    assert.equal(r.to, "Bob <bob@example.com>");
    assert.equal(r.subject, "Re: Plans");
    assert.equal(r.inReplyTo, "<m1@example.com>");
    assert.match(r.html, /<blockquote/);
    assert.match(r.html, /Sig/);
    const all = replyData("reply-all", "a", "me@example.com", "", msg);
    assert.doesNotMatch(all.to + all.cc, /me@example\.com/);
    assert.match(all.to + all.cc, /carol@example\.com/);
    assert.match(all.cc, /dan@example\.com/);
    const fwd = replyData("forward", "a", "me@example.com", "", msg);
    assert.equal(fwd.to, "");
    assert.equal(fwd.subject, "Fwd: Plans");
    assert.match(newMessage("a", "Cheers\nMe").html, /Cheers<br>Me/);
});

test("mailto links fill the compose form", () => {
    const d = mailtoData("a", "", "mailto:ann@example.com?cc=bob@example.com&subject=Hi%20there&body=Line%201%0ALine%202");
    assert.equal(d.to, "ann@example.com");
    assert.equal(d.cc, "bob@example.com");
    assert.equal(d.subject, "Hi there");
    assert.match(d.text, /Line 1\nLine 2/);
});

// ------------------------------------------------------------------ providers

test("summaryFromGmail maps metadata", () => {
    const s = summaryFromGmail(
        {
            id: "abc",
            labelIds: ["INBOX", "UNREAD", "STARRED"],
            snippet: "Hi &amp; bye",
            internalDate: "1765965600000",
            payload: {
                mimeType: "multipart/mixed",
                headers: [
                    {name: "From", value: "Ann <ann@example.com>"},
                    {name: "Subject", value: "Hello"},
                ],
            },
        },
        "acc",
        "inbox",
    );
    assert.equal(s.unread, true);
    assert.equal(s.starred, true);
    assert.equal(s.snippet, "Hi & bye");
    assert.equal(s.from[0].address, "ann@example.com");
    assert.equal(s.date, 1765965600000);
    assert.equal(s.hasAttachments, true);
});

test("Gmail provider talks to the API with a renewed token", async () => {
    const calls = [];
    const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {"content-type": "application/json"}});
    let tokenCalls = 0;
    const fetcher = async (url, init = {}) => {
        calls.push({url, method: init.method ?? "GET", body: init.body});
        if (url === GOOGLE_TOKEN_URL) {
            tokenCalls++;
            return json({access_token: `tok${tokenCalls}`, expires_in: 3600});
        }
        const u = new URL(url);
        const p = u.pathname.replace("/gmail/v1/users/me", "");
        if (init.headers?.authorization !== `Bearer tok${tokenCalls}`) return json({error: {message: "bad token"}}, 401);
        if (p === "/profile") return json({emailAddress: "me@gmail.com", historyId: "100"});
        if (p.startsWith("/labels/")) return json({messagesTotal: 10, messagesUnread: p.endsWith("INBOX") ? 3 : 0});
        if (p === "/messages" && u.searchParams.get("labelIds") === "INBOX") return json({messages: [{id: "m1"}, {id: "m2"}], nextPageToken: "next"});
        if (p === "/messages/m1" || p === "/messages/m2") {
            if (u.searchParams.get("format") === "raw") return json({raw: Buffer.from("Subject: x\r\n\r\nbody").toString("base64url")});
            return json({id: p.slice(10), labelIds: ["INBOX"], payload: {headers: [{name: "Subject", value: `S ${p.slice(10)}`}]}});
        }
        if (p === "/messages/batchModify" || p === "/messages/send") return new Response(null, {status: 204});
        if (p === "/history") return json({history: [{messagesAdded: [{message: {id: "m2", labelIds: ["INBOX", "UNREAD"]}}]}], historyId: "101"});
        return json({error: {message: `unexpected ${p}`}}, 500);
    };
    const g = new GmailProvider("acc", () => ({clientId: "id.apps.googleusercontent.com", clientSecret: "secretsecret"}), "refresh", fetcher);
    await g.verify();
    const c = await g.counts();
    assert.equal(c.inbox.unread, 3);
    const page = await g.list("inbox", null, "");
    assert.deepEqual(page.items.map((m) => m.subject), ["S m1", "S m2"]);
    assert.equal(page.next, "next");
    assert.equal((await g.fetchRaw("inbox", "m1")).toString(), "Subject: x\r\n\r\nbody");
    await g.setUnread("inbox", ["m1"], false);
    const mod = calls.find((x) => x.url.endsWith("/batchModify"));
    assert.deepEqual(JSON.parse(mod.body), {ids: ["m1"], removeLabelIds: ["UNREAD"]});
    await g.setStarred("inbox", ["m1"], true);
    await g.setStarred("starred", ["m1"], false);
    assert.deepEqual(calls.filter((x) => x.url.endsWith("/batchModify")).slice(1).map((x) => JSON.parse(x.body)), [{ids: ["m1"], addLabelIds: ["STARRED"]}, {ids: ["m1"], removeLabelIds: ["STARRED"]}]);
    await g.send({raw: Buffer.from("raw"), recipients: ["a@b.c"], from: "me@gmail.com"});
    assert.equal(JSON.parse(calls.find((x) => x.url.endsWith("/messages/send")).body).raw, Buffer.from("raw").toString("base64url"));
    const polled = await g.poll();
    assert.deepEqual(polled.newInbox.map((m) => m.id), []); // m2 metadata has no UNREAD label, so it is not new-unread
    assert.equal(tokenCalls, 1, "token is reused while valid");
});

test("Gmail gets the Bcc header (it has no envelope); SMTP accounts never do", async () => {
    const sentBy = async (kind) => {
        const svc = new MailService({accounts: {get: () => ({id: "a", kind, email: "me@example.com", name: ""})}});
        let msg;
        svc.run = async (_id, fn) => fn({send: async (m) => void (msg = m)});
        svc.refreshCounts = async () => {};
        await svc.send({accountId: "a", to: "to@example.com", cc: "", bcc: "hidden@example.com", subject: "s", html: "", text: "x", plain: true, attachments: [], inReplyTo: "", references: [], draftId: null});
        return msg;
    };
    const gmail = await sentBy("gmail");
    assert.match(gmail.raw.toString(), /^Bcc: hidden@example\.com\r$/m);
    const imap = await sentBy("imap");
    assert.doesNotMatch(imap.raw.toString(), /^Bcc:/im);
    assert.deepEqual(imap.recipients, ["to@example.com", "hidden@example.com"]);
});

test("Google sign-in completes the loopback flow with PKCE", async () => {
    let authUrl = "";
    const fetcher = async (url, init) => {
        assert.equal(url, GOOGLE_TOKEN_URL);
        const body = new URLSearchParams(init.body);
        assert.equal(body.get("code"), "the-code");
        assert.ok(body.get("code_verifier").length >= 43);
        assert.match(body.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+$/);
        return new Response(JSON.stringify({access_token: "a", refresh_token: "r", expires_in: 3600, scope: "https://mail.google.com/"}), {status: 200});
    };
    const tokens = await signInWithGoogle(
        {clientId: "id.apps.googleusercontent.com", clientSecret: "secretsecret"},
        (url) => {
            authUrl = url;
            const u = new URL(url);
            assert.equal(u.searchParams.get("code_challenge_method"), "S256");
            assert.equal(u.searchParams.get("access_type"), "offline");
            const redirect = u.searchParams.get("redirect_uri");
            // A wrong state is refused, the right one completes.
            void fetch(`${redirect}/?code=x&state=wrong`).then(() => fetch(`${redirect}/?code=the-code&state=${u.searchParams.get("state")}`));
        },
        fetcher,
    );
    assert.ok(authUrl.startsWith("https://accounts.google.com/"));
    assert.equal(tokens.refreshToken, "r");
});

test("IMAP attachment detection", () => {
    assert.equal(hasAttachment({type: "multipart/mixed", childNodes: [{type: "text/plain"}, {type: "application/pdf", disposition: "attachment", dispositionParameters: {filename: "a.pdf"}}]}), true);
    assert.equal(hasAttachment({type: "multipart/alternative", childNodes: [{type: "text/plain"}, {type: "text/html"}]}), false);
    assert.equal(hasAttachment({type: "image/png", disposition: "inline", parameters: {name: "logo.png"}}), false);
});

test("IMAP presets use encrypted connections", () => {
    assert.ok(IMAP_PRESETS.length >= 5);
    for (const p of IMAP_PRESETS) {
        assert.ok(["tls", "starttls"].includes(p.settings.imapSecurity), p.id);
        assert.ok(["tls", "starttls"].includes(p.settings.smtpSecurity), p.id);
        assert.ok(p.steps.length >= 2, `${p.id} has no on-screen steps`);
        for (const url of [p.helpUrl, p.openUrl]) assert.ok(url === "" || (url.startsWith("https://") && isPresetLink(url)), p.id);
        assert.equal(p.openUrl === "", p.openLabel === "", p.id);
        assert.ok(!p.domains.some((d) => /outlook|hotmail|live\.com/.test(d)), `${p.id} covers a provider that is not supported`);
    }
    const domains = IMAP_PRESETS.flatMap((p) => p.domains);
    assert.equal(new Set(domains).size, domains.length, "a domain belongs to one preset");
    for (const url of ["", "https://example.com/", "https://login.yahoo.com/other"]) assert.equal(isPresetLink(url), false);
});

// ------------------------------------------------------------------ Tuta, network, updater

test("Tuta unread count is read from the page title", () => {
    assert.equal(unreadFromTitle("tuta", "(12) Tuta Mail"), 12);
    assert.equal(unreadFromTitle("tuta", "Tuta Mail"), 0);
    assert.equal(unreadFromTitle("tuta", "Inbox (3)"), 0);
});

test("Yahoo unread count is read from the page title, not from subjects", () => {
    assert.equal(unreadFromTitle("yahoo", "(7 unread) - someone@yahoo.com - Yahoo Mail"), 7);
    assert.equal(unreadFromTitle("yahoo", "(7) - someone@yahoo.com - Yahoo Mail"), 7);
    assert.equal(unreadFromTitle("yahoo", "someone@yahoo.com - Yahoo Mail"), 0);
    assert.equal(unreadFromTitle("yahoo", "Report (2024) - someone@yahoo.com - Yahoo Mail"), 0);
    assert.equal(unreadFromTitle("yahoo", "(2024) Report - someone@yahoo.com - Yahoo Mail"), 0);
});

test("Yahoo sessions reach Yahoo and its robot check only; services never mix", () => {
    const yahoo = (url, type) => decideWebRequest("yahoo", url, type);
    assert.equal(yahoo("https://mail.yahoo.com/", "mainFrame"), true);
    assert.equal(yahoo("https://login.yahoo.com/", "mainFrame"), true);
    assert.equal(yahoo("https://s.yimg.com/x.js", "script"), true);
    assert.equal(yahoo("https://www.google.com/recaptcha/api.js", "script"), true);
    assert.equal(yahoo("https://www.google.com/recaptcha/", "mainFrame"), false);
    assert.equal(yahoo("https://www.google.com/other.js", "script"), false);
    assert.equal(yahoo("https://pagead2.googlesyndication.com/x.js", "script"), false);
    assert.equal(yahoo("https://notyahoo.com/", "mainFrame"), false);
    assert.equal(yahoo("http://mail.yahoo.com/", "mainFrame"), false);
    assert.equal(yahoo("https://app.tuta.com/", "mainFrame"), false);
    assert.equal(decideWebRequest("tuta", "https://mail.yahoo.com/", "mainFrame"), false);
    assert.equal(decideWebRequest("tuta", "https://www.google.com/recaptcha/api.js", "script"), false);
});

test("website accounts keep their service; older ones without a known service are Tuta", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-web-"));
    const rec = (id, service) => ({id, kind: "web", email: "Mail", name: "", color: "", signature: "", service});
    try {
        fs.writeFileSync(path.join(dir, "accounts.json"), JSON.stringify({accounts: [rec("aaaa-1", "yahoo"), rec("aaaa-2", "tuta"), rec("aaaa-3", "constructor")]}));
        assert.deepEqual(new (load("main/accounts.js").AccountStore)(dir).all().map((a) => a.service), ["yahoo", "tuta", "tuta"]);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});

test("Tuta sessions may only reach Tuta (and https images)", () => {
    assert.equal(decideWebRequest("tuta", "https://app.tuta.com/", "mainFrame"), true);
    assert.equal(decideWebRequest("tuta", "wss://app.tuta.com/event", "webSocket"), true);
    assert.equal(decideWebRequest("tuta", "http://app.tuta.com/", "mainFrame"), false);
    assert.equal(decideWebRequest("tuta", "https://evil.example/x.js", "script"), false);
    assert.equal(decideWebRequest("tuta", "https://images.example/x.png", "image"), true);
    assert.equal(decideWebRequest("tuta", "https://tuta.com.evil.example/", "mainFrame"), false);
});

test("updater compares versions and reads releases and checksums", () => {
    assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
    assert.equal(isNewerVersion("v1.10.0", "1.9.9"), true);
    assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
    assert.equal(isNewerVersion("1.0.0-beta.1", "0.9.0"), true);
    assert.equal(isNewerVersion("0.9.0", "1.0.0"), false);
    const rel = parseRelease({tag_name: "v1.2.3", html_url: "https://github.com/JurgenLeitner/central-station/releases/tag/v1.2.3", body: "notes", assets: [{name: "CentralStation-Setup-1.2.3.exe", browser_download_url: "https://github.com/JurgenLeitner/central-station/releases/download/v1.2.3/CentralStation-Setup-1.2.3.exe", size: 1}]});
    assert.equal(rel.version, "1.2.3");
    assert.equal(parseRelease({nope: 1}), null);
    const sums = parseSums(`${"a".repeat(64)}  CentralStation-Setup-1.2.3.exe\n${"b".repeat(64)} *CentralStation-1.2.3.AppImage\n`);
    assert.equal(sums.get("CentralStation-Setup-1.2.3.exe"), "a".repeat(64));
    assert.equal(sums.get("CentralStation-1.2.3.AppImage"), "b".repeat(64));
});

test("Gmail with an app password is grouped with Gmail and does not save sent mail twice", () => {
    const {AccountStore, isGmailAccount} = load("main/accounts.js");
    const {isGoogleHost} = load("main/providers/presets.js");
    const preset = IMAP_PRESETS.find((p) => p.id === "gmail");
    assert.equal(preset.settings.saveSent, false);
    assert.ok(isGoogleHost(preset.settings.imapHost));
    assert.equal(isGoogleHost("imap.gmail.com.example.com"), false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-acc-"));
    try {
        const store = new AccountStore(dir);
        const add = (id, email, imap) => store.add({id, kind: "imap", email, name: "", color: "", signature: "", imap: {...imap, username: email, folders: {sent: "", drafts: "", trash: ""}}});
        add("other-1", "a@yahoo.com", IMAP_PRESETS.find((p) => p.id === "yahoo").settings);
        add("gmail-1", "a@example.com", preset.settings);
        assert.deepEqual(new AccountStore(dir).all().map((a) => [a.id, isGmailAccount(a)]), [["gmail-1", true], ["other-1", false]]);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});

test("Gmail API: sections use the category labels and Primary is everything else", async () => {
    const asked = [];
    const inbox = [
        {id: "m3", labels: ["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"]},
        {id: "m2", labels: ["INBOX", "UNREAD"]},
        {id: "m1", labels: ["INBOX", "CATEGORY_UPDATES"]},
    ];
    const json = (o) => new Response(JSON.stringify(o), {status: 200});
    const fetcher = async (url) => {
        if (url === GOOGLE_TOKEN_URL) return json({access_token: "a", expires_in: 3600});
        const u = new URL(url);
        const one = /\/messages\/(\w+)$/.exec(u.pathname);
        if (one) return json({id: one[1], labelIds: inbox.find((m) => m.id === one[1]).labels, internalDate: "1", payload: {headers: []}});
        const labels = u.searchParams.getAll("labelIds");
        const q = u.searchParams.get("q") ?? "";
        asked.push(q);
        const primary = q.includes("-category:promotions") && q.includes("-category:updates");
        const hits = inbox.filter((m) => labels.every((l) => m.labels.includes(l)) && (!primary || !m.labels.some((l) => l.startsWith("CATEGORY_"))));
        return json({messages: hits.slice(0, Number(u.searchParams.get("maxResults"))).map((m) => ({id: m.id}))});
    };
    const g = new GmailProvider("acc", () => ({clientId: "id.apps.googleusercontent.com", clientSecret: "secretsecret"}), "refresh", fetcher);
    const ids = async (...a) => (await g.list("inbox", null, ...a)).items.map((m) => m.id);
    assert.deepEqual(await ids("", "primary"), ["m2"]);
    assert.deepEqual(await ids("", "promotions"), ["m3"]);
    await ids("invoice", "primary");
    assert.equal(asked.at(-1), "invoice", "a search covers the whole Inbox");
    assert.deepEqual(await ids("", undefined, "unread"), ["m3", "m2"]);
    assert.deepEqual(await ids("", "promotions", "unread"), ["m3"]);
    assert.deepEqual(await ids("", undefined, "starred"), []);
    await ids("invoice OR bill", "primary", "read");
    assert.equal(asked.at(-1), "(invoice OR bill) is:read");
    assert.deepEqual(await g.sections(), {primaryUnread: 1, others: {promotions: {newest: "m3", unread: true}, updates: {newest: "m1", unread: false}}});
});

test("only Primary notifies; another section gets a dot until it is opened", async () => {
    const lists = new Map();
    const headers = {get: (id, key) => lists.get(`${id}/${key}`) ?? null, put: (id, key, items) => lists.set(`${id}/${key}`, items)};
    const svc = new MailService({accounts: {get: () => ({id: "a", kind: "gmail"})}, headers});
    const sale = {id: "9", subject: "Sale", section: "promotions"};
    const provider = {
        counts: async () => ({inbox: {unread: 7, total: 9}}),
        sections: async () => ({primaryUnread: 2, others: {promotions: {newest: "9", unread: true}}}),
        poll: async () => ({newInbox: [sale]}),
        list: async () => ({items: [sale], next: null, total: 1, section: "promotions"}),
    };
    svc.run = async (_id, fn) => fn(provider);
    const events = [];
    svc.on("new-mail", (e) => events.push(e.items.map((m) => m.subject)));
    await svc.refreshCounts("a");
    assert.equal(svc.totalUnread(), 2, "the unread number counts Primary only");
    assert.deepEqual(svc.allSections(), {a: {promotions: true}});
    await svc.checkNewMail("a");
    assert.deepEqual(events, []);
    provider.poll = async () => ({newInbox: [sale, {id: "10", subject: "Hello"}]});
    await svc.checkNewMail("a");
    assert.deepEqual(events, [["Hello"]]);
    await svc.list("a", "inbox", null, "", "promotions");
    assert.deepEqual(svc.allSections(), {a: {promotions: false}});
    assert.deepEqual(svc.cachedList("a", "inbox", "promotions").items, [sale]);
});

test("stars update the saved list; filtered lists are never saved as the folder", async () => {
    const puts = [];
    const patches = [];
    const headers = {get: () => null, put: (...a) => puts.push(a), patch: (...a) => patches.push(a.slice(1))};
    const svc = new MailService({accounts: {get: () => ({id: "a", kind: "gmail"})}, headers});
    const asked = [];
    svc.run = async (_id, fn) => fn({setStarred: async (...a) => void asked.push(a), list: async () => ({items: [], next: null, total: 0})});
    const changed = [];
    svc.on("changed", (e) => changed.push(e.folder));
    svc.on("changed", (e) => changed.push(e));
    changed.length = 0;
    await svc.star("a", "inbox", ["1"], true);
    await svc.star("a", "starred", ["2"], false);
    assert.deepEqual(asked, [["inbox", ["1"], true], ["starred", ["2"], false]]);
    assert.deepEqual(patches, [["inbox", ["1"], {starred: true}], ["starred", ["2"], {remove: true}]]);
    // The list shows the change by itself; Starred is listed afresh when opened.
    assert.deepEqual(changed.filter((e) => typeof e === "object"), [
        {accountId: "a", folder: "inbox", updated: {ids: ["1"], starred: true}},
        {accountId: "a", folder: "starred"},
        {accountId: "a", folder: "starred", removed: ["2"]},
    ]);
    await svc.list("a", "inbox", null, "", undefined, "unread");
    assert.equal(puts.length, 0);
    await svc.list("a", "inbox", null, "", undefined, "all");
    assert.equal(puts.length, 1);
});

test("pictures sent inside a message show, however the sender wrote the reference", async () => {
    const {parseMessage} = load("main/mime.js");
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const parse = (ref, {id = "i1@x", disp = "inline", mime = "image/png"} = {}) =>
        parseMessage(
            Buffer.from(
                `From: a@example.com\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary=B\r\n\r\n--B\r\nContent-Type: text/html\r\n\r\n<img src="cid:${ref}">\r\n--B\r\nContent-Type: ${mime}; name="a.png"\r\n${disp ? `Content-Disposition: ${disp}; filename="a.png"\r\n` : ""}Content-ID: <${id}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${png}\r\n--B--\r\n`,
            ),
        );
    for (const args of [["i1@x"], ["i1%40x"], ["I1@X"], ["i1@x", {mime: "image/jpg"}], ["i1@x", {mime: "application/octet-stream"}], ["i1@x", {disp: ""}]]) {
        const m = await parse(...args);
        assert.ok(cleanHtml(m.html, false).html.includes(`src="data:image/png;base64,${png}"`), JSON.stringify(args));
    }
    assert.equal((await parse("i1@x", {disp: ""})).attachments[0].inline, true, "not listed as an attachment as well");
    assert.equal((await parse("i1@x", {disp: "attachment"})).attachments[0].inline, false);
    assert.doesNotMatch(cleanHtml((await parse("other@x")).html, false).html, /src=/);
});

test("linked pictures: http is tried over https, backgrounds count and load too", async () => {
    const {inlineRemoteImages} = load("main/render.js");
    const mail = `<style>@import url("https://t.example/x.css");@font-face{font-family:F;src:url(https://t.example/f.woff)}.a{background:url('https://i.example/bg.png') no-repeat}</style>
        <img src="http://i.example/a.png"><img src="//i.example/b.png"><div style="background-image:url(https://i.example/c.png)">x</div><table background="https://i.example/d.png"><tr><td>url(https://i.example/text.png)</td></tr></table>`;
    const off = cleanHtml(mail, false);
    assert.equal(off.blocked, 5);
    assert.doesNotMatch(off.html.replace(/<td>.*<\/td>/, ""), /i\.example|t\.example/);
    const on = cleanHtml(mail, true);
    assert.deepEqual([...on.remote].sort(), ["a", "b", "bg", "c", "d"].map((n) => `https://i.example/${n}.png`));
    const fetched = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
    const html = await inlineRemoteImages(on.html, on.remote, async (url) => {
        fetched.push(url);
        return url.endsWith("/b.png") ? new Response("<html>not a picture", {headers: {"content-type": "image/png"}}) : new Response(png, {headers: {"content-type": "application/octet-stream"}});
    });
    assert.equal(fetched.length, 5);
    assert.equal(html.match(/data:image\/png;base64,/g).length, 4, "the file's contents decide, not its label");
    assert.doesNotMatch(html, /cs-remote|data-remote/);
    assert.match(html, /<td>url\(https:\/\/i\.example\/text\.png\)<\/td>/, "visible text is left alone");
});

test("list dates always carry the date", () => {
    const {listDate} = load("shared/format.js");
    const now = new Date(2026, 11, 20, 12, 0);
    const at = (...d) => new Date(...d).getTime();
    assert.equal(listDate(at(2026, 11, 20, 9, 5), false, now), "09:05");
    assert.equal(listDate(at(2026, 11, 19, 23, 59), false, now), "Yesterday 19 Dec");
    assert.equal(listDate(at(2026, 11, 17, 8, 0), false, now), "Thu 17 Dec");
    assert.equal(listDate(at(2026, 11, 13, 8, 0), false, now), "13 Dec");
    assert.equal(listDate(at(2025, 11, 12, 8, 0), false, now), "12 Dec 2025");
    assert.equal(listDate(at(2026, 11, 19, 8, 0), true, now), "19 Dec");
    assert.equal(listDate(at(2026, 11, 31, 8, 0), false, new Date(2027, 0, 1, 9)), "Yesterday 31 Dec");
    assert.equal(listDate(0, false, now), "");
});

test("spelling languages: English always, others only if known", () => {
    assert.deepEqual(defaultPrefs().privacy.spellLanguages, ["en"]);
    assert.deepEqual(sanitizePrefs({privacy: {spellLanguages: ["de", "xx", "ru", 5]}}).privacy.spellLanguages, ["en", "ru", "de"]);
});

// ------------------------------------------------------------------ Gmail quota (1.0.1)

/** A small Gmail that counts Google's quota units: 5 per list or message, 2 per history page, 1 per profile or label. */
const fakeGmail = (count = 60) => {
    const state = {
        units: 0,
        calls: [],
        historyId: 100,
        history: [],
        messages: Array.from({length: count}, (_, i) => ({id: `m${i}`, labelIds: ["INBOX", "UNREAD"]})),
        slowDown: 0,
    };
    const json = (o, status = 200) => new Response(JSON.stringify(o), {status});
    const cost = (p) => (p === "/profile" || p.startsWith("/labels/") ? 1 : p === "/history" ? 2 : p.endsWith("/batchModify") ? 50 : 5);
    state.fetcher = async (url, init = {}) => {
        if (url === GOOGLE_TOKEN_URL) return json({access_token: "a", expires_in: 3600});
        const u = new URL(url);
        const p = u.pathname.replace("/gmail/v1/users/me", "");
        if (state.slowDown > 0) {
            state.slowDown--;
            return json({error: {code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for quota metric 'Total Query Cost'"}}, 429);
        }
        state.units += cost(p);
        state.calls.push(p);
        if (p === "/profile") return json({emailAddress: "me@example.com", historyId: String(state.historyId)});
        if (p.startsWith("/labels/")) return json({messagesTotal: 1, messagesUnread: 1});
        if (p === "/history") {
            const out = {history: state.history, historyId: String(state.historyId)};
            state.history = [];
            return json(out);
        }
        if (p === "/messages") return json({messages: state.messages.slice(0, Number(u.searchParams.get("maxResults"))).map((m) => ({id: m.id}))});
        if (p === "/messages/batchModify") return new Response(null, {status: 204});
        const one = /^\/messages\/(\w+)$/.exec(p);
        if (one) {
            const m = state.messages.find((x) => x.id === one[1]);
            return m ? json({...m, labelIds: [...m.labelIds], internalDate: "1", payload: {headers: [{name: "Subject", value: `S ${m.id}`}]}}) : json({error: {message: "gone"}}, 404);
        }
        return json({error: {message: `unexpected ${p}`}}, 500);
    };
    return state;
};
const gmailOf = (fake) => new GmailProvider("acc", () => ({clientId: "id.apps.googleusercontent.com", clientSecret: "secretsecret"}), "refresh", fake.fetcher);

test("Gmail: a list fetched again costs a few units, not 255; changes from elsewhere still show", async () => {
    const fake = fakeGmail();
    const g = gmailOf(fake);
    await g.verify();
    fake.units = 0;
    const first = await g.list("inbox", null, "");
    assert.equal(first.items.length, 50);
    assert.equal(fake.units, 2 + 5 + 50 * 5, "first time: history, list and 50 messages");
    fake.units = 0;
    await g.list("inbox", null, "");
    assert.equal(fake.units, 2 + 5, "again: only the history and the list");

    // Read on a phone: the history says so, and the row turns read without fetching it again.
    fake.history = [{labelsRemoved: [{message: {id: "m3"}, labelIds: ["UNREAD"]}]}];
    fake.units = 0;
    const again = await g.list("inbox", null, "");
    assert.equal(again.items.find((m) => m.id === "m3").unread, false);
    assert.equal(fake.units, 7);

    // Marked here: no fetch afterwards either.
    await g.setUnread("inbox", ["m4"], false);
    await g.setStarred("inbox", ["m5"], true);
    fake.units = 0;
    const page = await g.list("inbox", null, "");
    assert.deepEqual([page.items.find((m) => m.id === "m4").unread, page.items.find((m) => m.id === "m5").starred], [false, true]);
    assert.equal(fake.units, 7);

    // New mail: one message fetched, reported once.
    fake.messages.unshift({id: "new1", labelIds: ["INBOX", "UNREAD"]});
    fake.history = [{messagesAdded: [{message: {id: "new1", labelIds: ["INBOX", "UNREAD"]}}]}];
    fake.units = 0;
    assert.deepEqual((await g.poll()).newInbox.map((m) => m.id), ["new1"]);
    assert.equal(fake.units, 2 + 5);
    assert.deepEqual((await g.poll()).newInbox, []);
});

test("Gmail: asked to slow down, it waits and tries again instead of failing", async () => {
    const saved = [...SLOW_DOWN_WAITS];
    SLOW_DOWN_WAITS.splice(0, SLOW_DOWN_WAITS.length, 1, 1, 1, 1, 1);
    try {
        const fake = fakeGmail(3);
        const g = gmailOf(fake);
        const slow = [];
        g.onSlowDown = (on) => slow.push(on);
        fake.slowDown = 3;
        assert.equal((await g.list("inbox", null, "")).items.length, 3);
        assert.deepEqual(slow.filter((x) => x === true).length, slow.filter((x) => x === false).length, "every slow-down ends");
        assert.ok(slow.length >= 1);
        fake.slowDown = 99;
        await assert.rejects(g.counts(), /Quota exceeded/, "gives up after about a minute");
    } finally {
        SLOW_DOWN_WAITS.splice(0, SLOW_DOWN_WAITS.length, ...saved);
    }
});

test("deleting one after another: counts once after the pause, rows dropped without a reload", async (t) => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const headers = {get: () => null, put: () => undefined, patch: () => undefined};
    const svc = new MailService({accounts: {get: () => ({id: "a", kind: "gmail"})}, headers});
    let countCalls = 0;
    const provider = {
        trash: async () => undefined,
        setUnread: async () => undefined,
        counts: async () => (countCalls++, {inbox: {unread: 0, total: 0}}),
        sections: async () => null,
    };
    svc.run = async (_id, fn) => fn(provider);
    const changed = [];
    svc.on("changed", (e) => changed.push(e));
    for (let i = 0; i < 10; i++) await svc.trash("a", "inbox", [`m${i}`]);
    await svc.mark("a", "inbox", ["x"], false);
    assert.equal(countCalls, 0, "nothing while deleting");
    assert.ok(changed.every((e) => e.removed || e.updated || e.folder === "trash"));
    assert.deepEqual(changed.filter((e) => e.folder === "inbox" && e.removed).length, 10);
    t.mock.timers.tick(3000);
    await new Promise((r) => setImmediate(r));
    assert.equal(countCalls, 1, "once, after the pause");
});

test("writing font and size: only known values are kept", () => {
    const {COMPOSE_FONTS} = load("shared/prefs.js");
    assert.deepEqual(defaultPrefs().writing, {font: "", size: 0});
    assert.deepEqual(sanitizePrefs({writing: {font: "albert-sans", size: 11}}).writing, {font: "albert-sans", size: 11});
    assert.deepEqual(sanitizePrefs({writing: {font: "Comic; } body{", size: 13}}).writing, {font: "", size: 0});
    for (const f of COMPOSE_FONTS) assert.doesNotMatch(f.stack, /"/, `${f.label}: no double quotes, it goes into a style attribute`);
    assert.ok(["inter", "albert-sans", "hanken-grotesk"].every((id) => COMPOSE_FONTS.find((f) => f.id === id)?.bundled));
});

test("link hint says where a link goes and what a click does", async () => {
    const {pathToFileURL} = await import("node:url");
    const {linkHint} = await import(pathToFileURL(path.join(dist, "ui", "renderer", "dom.js")).href);
    assert.deepEqual(linkHint("https://example.com/a?b=1"), {where: "https://example.com/a?b=1", how: "Click to open in your browser"});
    assert.deepEqual(linkHint("mailto:anna%40example.com?subject=Hi"), {where: "anna@example.com", how: "Click to write to anna@example.com"});
});
