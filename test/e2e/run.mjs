// End-to-end test of the real application against a local IMAP + SMTP server.
//
// Uses a throw-away profile and never touches real accounts. A local hoodiecrow
// IMAP server and smtp-server run over TLS with a temporary certificate that is
// trusted only for this run. Run: npm run test:e2e (on Linux under xvfb-run).
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {_electron as electron} from "playwright-core";

import {withSections} from "../gmail-like.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..", "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cs-e2e-"));
const profile = path.join(tmp, "profile");
const out = path.join(root, "test", ".artifacts");
fs.mkdirSync(out, {recursive: true});

// ------------------------------------------------------------------ local mail servers

execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem")], {stdio: "ignore"});
const credentials = {key: fs.readFileSync(path.join(tmp, "key.pem")), cert: fs.readFileSync(path.join(tmp, "cert.pem"))};
const msg = (from, subject, body, type = "text/plain") =>
    `From: ${from}\r\nTo: Test User <testuser@example.com>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}\r\n`;
const withAttachment = (from, subject) =>
    `From: ${from}\r\nTo: testuser@example.com\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: <att-${Date.now()}@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Report <b>attached</b>. <img src="https://tracker.example/pixel.gif"></p><script>alert(1)</script>\r\n--b1\r\nContent-Type: text/csv; name="numbers.csv"\r\nContent-Disposition: attachment; filename="numbers.csv"\r\n\r\na,b\r\n1,2\r\n--b1--\r\n`;

const hoodiecrow = require("hoodiecrow-imap");
const {SMTPServer} = require("smtp-server");
const imap = hoodiecrow({
    secureConnection: true,
    credentials,
    plugins: ["IDLE", "SPECIAL-USE", "UIDPLUS", "MOVE", "ID", "ENABLE", "UNSELECT", "LITERALPLUS"],
    storage: {
        INBOX: {
            messages: [
                {raw: msg("Alice Example <alice@example.com>", "Welcome aboard", "Hello from Alice"), flags: ["\\Seen"]},
                {raw: withAttachment("Bob Example <bob@example.com>", "Quarterly report")},
                {raw: msg("Carol Example <carol@example.com>", "Lunch on Friday?", "Are you free on Friday?")},
            ],
        },
        "": {separator: "/", folders: {Sent: {"special-use": "\\Sent", messages: []}, Drafts: {"special-use": "\\Drafts", messages: []}, Trash: {"special-use": "\\Trash", messages: []}}},
    },
});
const filed = (section, raw) => `X-Test-Section: ${section}\r\n${raw}`;
// Several To and Cc addresses (the preview header once squeezed the sender), and links to hover and click.
const teamUpdate = `From: Team Example <team@example.com>\r\nTo: Test User <testuser@example.com>, Second Person <second@example.com>\r\nCc: Third Person <third@example.com>, Fourth Person <fourth@example.com>, Fifth Person <fifth@example.com>\r\nSubject: Team update\r\nDate: ${new Date(Date.now() - 3600_000).toUTCString()}\r\nMessage-ID: <team-1@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>See <a href="https://example.com/plan">the plan</a> or <a href="mailto:anna@example.com">write to Anna</a>.</p>\r\n`;
const gmailLike = withSections(
    hoodiecrow({
        secureConnection: true,
        credentials,
        plugins: ["IDLE", "SPECIAL-USE", "UIDPLUS", "MOVE", "ID", "ENABLE", "UNSELECT", "LITERALPLUS", "X-GM-EXT-1"],
        storage: {
            INBOX: {
                messages: [
                    {raw: filed("updates", msg("Example Bank <bank@example.com>", "Your statement is ready", "Statement")), flags: ["\\Seen"]},
                    {raw: msg("Dana Example <dana@example.com>", "Weekend plans", "Shall we go hiking?")},
                    {raw: filed("promotions", msg("Example Shop <shop@example.com>", "20% off everything", "Sale"))},
                    {raw: filed("social", msg("Example Network <social@example.com>", "You have a new follower", "Hi")), flags: ["\\Seen"]},
                    {raw: filed("forums", msg("Example List <list@example.com>", "Re: Meeting notes", "Notes")), flags: ["\\Seen"]},
                    {raw: filed("updates", teamUpdate), flags: ["\\Seen"]},
                ],
            },
            "": {
                separator: "/",
                folders: {
                    Sent: {"special-use": "\\Sent", messages: []},
                    Drafts: {"special-use": "\\Drafts", messages: []},
                    Starred: {"special-use": "\\Flagged", messages: [{raw: msg("Erin Example <erin@example.com>", "Flight tickets", "Keep"), flags: ["\\Seen", "\\Flagged"]}]},
                    Trash: {"special-use": "\\Trash", messages: []},
                },
            },
        },
    }),
);
const sent = [];
const smtp = new SMTPServer({
    secure: true,
    ...credentials,
    onAuth: (a, _s, cb) => (a.username === "testuser" && a.password === "testpass" ? cb(null, {user: "testuser"}) : cb(new Error("Invalid login"))),
    onData: (stream, session, cb) => {
        const chunks = [];
        stream.on("data", (c) => chunks.push(c));
        stream.on("end", () => {
            sent.push({to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks).toString()});
            cb();
        });
    },
    logger: false,
});
const imapPort = await new Promise((r) => imap.listen(0, "127.0.0.1", () => r(imap.server.address().port)));
const gmailLikePort = await new Promise((r) => gmailLike.listen(0, "127.0.0.1", () => r(gmailLike.server.address().port)));
const smtpPort = await new Promise((r) => smtp.listen(0, "127.0.0.1", () => r(smtp.server.address().port)));

// ------------------------------------------------------------------ helpers

const results = [];
const check = async (name, fn) => {
    try {
        await fn();
        results.push({name, ok: true});
        console.log(`  ok   ${name}`);
    } catch (e) {
        results.push({name, ok: false});
        console.log(`  FAIL ${name}\n       ${String(e?.message ?? e).split("\n").slice(0, 4).join("\n       ")}`);
    }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await electron.launch({
    args: ["."],
    cwd: root,
    env: {
        ...process.env,
        CS_TEST_PROFILE: profile,
        CS_TEST_NO_EXTERNAL: "1",
        CS_TEST_DESKTOP_DIR: path.join(profile, "_desktop"),
        CS_TEST_LAUNCHER_DIR: path.join(profile, "_launcher"),
        NODE_EXTRA_CA_CERTS: path.join(tmp, "cert.pem"),
    },
    timeout: 60_000,
});
// Says why, if spelling suggestions do not come (dictionaries are downloaded on Linux).
await app.evaluate(({app, session}) => {
    globalThis.spellingEvents = [];
    const listen = (s) => {
        for (const e of ["initialized", "download-begin", "download-success", "download-failure"]) s.on(`spellcheck-dictionary-${e}`, (_e, l) => globalThis.spellingEvents.push(`${e} ${l}`));
    };
    void app.whenReady().then(() => listen(session.defaultSession));
    app.on("session-created", listen);
});
const consoleErrors = [];
const watch = (p) => {
    p.on("console", (m) => m.type() === "error" && consoleErrors.push(`${p.url()}: ${m.text()}`));
    p.on("pageerror", (e) => consoleErrors.push(`${p.url()}: ${e.message}`));
};
app.on("window", watch);

try {
    const shell = await app.firstWindow();
    watch(shell);
    await shell.waitForLoadState("domcontentloaded");
    await shell.waitForSelector(".col-accounts .side-top");

    await check("main window loads from cstation://app with three columns", async () => {
        assert.match(shell.url(), /^cstation:\/\/app\/renderer\/index\.html/);
        for (const sel of ["#col-accounts", "#col-list", "#col-reader", "#titlebar"]) assert.ok(await shell.locator(sel).isVisible(), sel);
        assert.match(await shell.locator(".side-empty").innerText(), /No accounts yet/);
    });

    await check("app page has no Node.js and only the narrow bridge", async () => {
        const r = await shell.evaluate(() => ({req: typeof require, proc: typeof process, bridge: Object.keys(window.cs ?? {}).sort().join(",")}));
        assert.deepEqual(r, {req: "undefined", proc: "undefined", bridge: "invoke,on"});
    });

    await check("settings open with every section", async () => {
        await shell.click("#btn-settings");
        await shell.waitForSelector("#settings:not([hidden]) .nav-item");
        const labels = await shell.locator(".nav-item span").allInnerTexts();
        for (const l of ["Accounts", "Appearance", "Reading", "Notifications", "Window & startup", "Attachments", "Storage", "Privacy & security", "About & updates"]) {
            assert.ok(labels.includes(l), l);
            await shell.locator(".nav-item", {hasText: l}).click();
            await shell.waitForSelector(".settings-page .page-title");
        }
        await shell.locator(".nav-item", {hasText: "Appearance"}).click();
        await shell.screenshot({path: path.join(out, "settings-appearance.png")});
        await shell.locator(".nav-item", {hasText: "Accounts"}).click();
    });

    await check("Add account offers Gmail and Other mail, with the steps on screen", async () => {
        await shell.screenshot({path: path.join(out, "settings-accounts.png")});
        const open = shell.locator("#settings .btn", {hasText: "Add account"});
        await open.click();
        const m = shell.locator(".modal");
        assert.deepEqual(await m.locator(".choice strong").allInnerTexts(), ["Gmail", "Other mail"]);
        await shell.waitForTimeout(400); // let the fade-in finish
        await shell.screenshot({path: path.join(out, "add-1.png")});

        await m.locator(".choice", {hasText: "Gmail"}).first().click();
        await m.locator(".btn", {hasText: "Open app passwords"}).waitFor();
        assert.equal(await m.locator(".guide li").count(), 3);
        await m.locator('input[type="email"]').fill("someone@example.com");
        await m.locator('input[type="password"]').fill("my-normal-password");
        await m.locator('input[type="password"]').press("Enter");
        await m.locator(".form-error", {hasText: "16 letters"}).waitFor();
        const box = async (sel) => m.locator(sel).boundingBox();
        const [panel, button] = [await shell.locator(".modal").boundingBox(), await box(".btn.primary")];
        assert.ok(button.y + button.height < panel.y + panel.height, "Connect stays in view");
        await shell.locator(".modal-overlay").click({position: {x: 4, y: 4}});
        assert.equal(await m.locator('input[type="email"]').inputValue(), "someone@example.com", "a click beside the panel keeps the form");
        await m.locator('input[type="password"]').fill("");
        await shell.screenshot({path: path.join(out, "add-gmail.png")});
        await m.locator("[role=radio]", {hasText: "Advanced"}).click();
        await m.locator(".btn", {hasText: "Create project"}).waitFor();
        await shell.screenshot({path: path.join(out, "add-gmail-advanced.png")});
        await m.locator(".btn.primary", {hasText: "Continue with Google"}).click();
        await m.locator(".form-error").waitFor();

        await m.locator('[aria-label="Back"]').click();
        await m.locator(".choice", {hasText: "Other mail"}).click();
        const tiles = await m.locator(".choice strong").allInnerTexts();
        assert.equal(new Set(tiles).size, tiles.length, "every provider once");
        for (const name of ["Yahoo Mail", "iCloud Mail", "GMX", "Tuta", "Yahoo website", "Another provider"]) assert.ok(tiles.includes(name), name);
        await shell.screenshot({path: path.join(out, "add-other.png")});

        await m.locator(".choice", {hasText: "GMX"}).click();
        const host = m.locator(".field", {hasText: "Incoming (IMAP) server"}).locator("input");
        assert.equal(await host.inputValue(), "imap.gmx.com");
        await m.locator('input[type="email"]').fill("someone@gmx.net");
        await m.locator('input[type="email"]').blur();
        assert.equal(await host.inputValue(), "imap.gmx.net", "the address picks the right servers");
        await m.locator('[aria-label="Back"]').click();
        await m.locator(".choice", {hasText: "Yahoo Mail"}).click();
        await m.locator(".btn", {hasText: "Open Account Security"}).waitFor();
        await m.locator("summary", {hasText: "No Create app password button?"}).click();
        await shell.screenshot({path: path.join(out, "add-yahoo.png")});
        await m.locator(".btn", {hasText: "Use Yahoo's website"}).click();
        await m.locator(".btn.primary", {hasText: "Open Yahoo"}).waitFor();
        await shell.screenshot({path: path.join(out, "add-yahoo-website.png")});
        await m.locator('[aria-label="Back"]').click();
        await m.locator(".choice", {hasText: "Tuta"}).last().click();
        await m.locator(".btn.primary", {hasText: "Open Tuta"}).waitFor();
        await m.locator('[aria-label="Back"]').click();
        await m.locator(".choice", {hasText: "Another provider"}).click();
        await m.locator('input[type="email"]').fill("someone@outlook.com");
        await m.locator('input[type="password"]').fill("x");
        await m.locator(".btn.primary").click();
        await m.locator(".form-error", {hasText: "Microsoft 365"}).waitFor();
        await shell.keyboard.press("Escape");
        assert.equal(await m.count(), 0);
    });

    await check("adds an IMAP account through the panel", async () => {
        await shell.locator("#settings .btn", {hasText: "Add account"}).click();
        const m = shell.locator(".modal");
        await m.locator(".choice", {hasText: "Other mail"}).click();
        await m.locator(".choice", {hasText: "Another provider"}).click();
        await m.locator('input[type="email"]').fill("testuser@example.com");
        await m.locator('input[type="password"]').fill("testpass");
        await m.locator(".field", {hasText: "Your name"}).locator("input").fill("Test User");
        await m.locator("summary").click();
        const field = (label) => m.locator(".field", {hasText: label}).locator("input, select").first();
        await field("Incoming (IMAP) server").fill("localhost");
        await m.locator(".form-grid").nth(0).locator("input").nth(1).fill(String(imapPort));
        await field("Outgoing (SMTP) server").fill("localhost");
        await m.locator(".form-grid").nth(1).locator("input").nth(1).fill(String(smtpPort));
        await field("User name").fill("testuser");
        await m.locator(".btn", {hasText: "Test connection"}).click();
        await m.locator(".form-ok", {hasText: "Connected"}).waitFor({timeout: 20_000});
        await m.locator(".btn.primary", {hasText: "Connect"}).click();
        await shell.waitForSelector(".settings-page .row-label:has-text('Test User (testuser@example.com)')", {timeout: 20_000});
        await shell.locator(".nav-close").click();
        await shell.waitForSelector("#mail:not([hidden])");
    });

    await check("inbox lists the messages, newest first, with unread styling", async () => {
        await shell.waitForSelector(".msg", {timeout: 20_000});
        const subjects = await shell.locator(".msg .m-subject").allInnerTexts();
        assert.deepEqual(subjects, ["Lunch on Friday?", "Quarterly report", "Welcome aboard"]);
        assert.equal(await shell.locator(".msg.unread").count(), 2);
        await shell.locator(".acct .badge, .folder .badge").first().waitFor({timeout: 10_000});
        assert.ok(await shell.locator(".folder", {hasText: "Inbox"}).isVisible());
        assert.deepEqual(await shell.locator(".folder .label").allInnerTexts(), ["Inbox", "Sent", "Drafts", "Trash"]);
    });

    await check("preview shows a cleaned body with blocked images and the attachment", async () => {
        await shell.locator(".msg", {hasText: "Quarterly report"}).click();
        await shell.waitForSelector(".reader-subject:has-text('Quarterly report')");
        assert.match(await shell.locator(".images-banner").innerText(), /1 linked picture blocked/);
        assert.match(await shell.locator(".att").innerText(), /numbers\.csv/);
        const frame = shell.frameLocator(".body-frame");
        await frame.locator("b", {hasText: "attached"}).waitFor();
        assert.equal(await frame.locator("script").count(), 0);
        const src = await shell.locator(".body-frame").getAttribute("src");
        assert.match(src, /^cstation:\/\/mail\//);
        await sleep(1500); // mark-as-read delay
        assert.equal(await shell.locator(".msg.unread").count(), 1);
        await shell.screenshot({path: path.join(out, "main-window.png")});
    });

    await check("clicking an attachment opens the preview window", async () => {
        const [viewer] = await Promise.all([app.waitForEvent("window", {timeout: 15_000}), shell.locator(".att .a-name").click()]);
        await viewer.waitForLoadState("domcontentloaded");
        assert.match(viewer.url(), /^cstation:\/\/viewer\//);
        await sleep(1500);
        await viewer.screenshot({path: path.join(out, "attachment-viewer.png")});
        await viewer.close();
    });

    await check("double-click opens the message in its own window", async () => {
        const [win] = await Promise.all([app.waitForEvent("window", {timeout: 15_000}), shell.locator(".msg", {hasText: "Welcome aboard"}).dblclick()]);
        await win.waitForSelector(".reader-subject:has-text('Welcome aboard')");
        assert.match(win.url(), /message\.html#/);
        await win.frameLocator(".body-frame").locator("text=Hello from Alice").waitFor();
        await win.screenshot({path: path.join(out, "message-window.png")});
        await win.close();
    });

    await check("reply, write and send over SMTP; a copy lands in Sent", async () => {
        await shell.locator(".msg", {hasText: "Lunch on Friday?"}).click();
        await shell.waitForSelector(".reader-subject:has-text('Lunch on Friday?')");
        const [c] = await Promise.all([app.waitForEvent("window", {timeout: 15_000}), shell.locator(".reader-bar .icon-btn[title^='Reply (R)']").click()]);
        await c.waitForSelector(".editor");
        assert.equal(await c.locator('input[aria-label="To"]').inputValue(), "Carol Example <carol@example.com>");
        assert.equal(await c.locator('input[aria-label="Subject"]').inputValue(), "Re: Lunch on Friday?");
        await c.locator(".editor").evaluate((el) => {
            el.focus();
            const r = document.createRange();
            r.setStart(el, 0);
            r.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(r);
        });
        await c.keyboard.type("Friday works for me.");
        await c.screenshot({path: path.join(out, "compose-window.png")});
        const closed = c.waitForEvent("close", {timeout: 20_000});
        await c.locator(".btn.primary", {hasText: "Send"}).click();
        await closed;
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0].to, ["carol@example.com"]);
        assert.match(sent[0].raw, /Friday works for me/);
        assert.match(sent[0].raw, /^In-Reply-To: <.+@example\.com>/m);
        await shell.locator(".folder", {hasText: "Sent"}).click();
        await shell.waitForSelector(".msg:has-text('Re: Lunch on Friday?')", {timeout: 15_000});
    });

    await check("delete moves to Trash, restore brings it back", async () => {
        await shell.locator(".folder", {hasText: "Inbox"}).click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')");
        await shell.locator(".msg", {hasText: "Welcome aboard"}).click();
        await shell.locator("#list-scroll").press("Delete");
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {state: "detached"});
        await shell.locator(".folder", {hasText: "Trash"}).click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {timeout: 15_000});
        await shell.locator(".msg", {hasText: "Welcome aboard"}).click();
        await shell.locator(".reader-bar .icon-btn[title='Restore to Inbox']").click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {state: "detached"});
        await shell.locator(".folder", {hasText: "Inbox"}).click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {timeout: 15_000});
    });

    await check("the small delete icon in a row moves just that message to Trash", async () => {
        const row = shell.locator(".msg", {hasText: "Welcome aboard"});
        const others = (await shell.locator(".msg").count()) - 1;
        await row.locator(".m-del").click();
        await row.waitFor({state: "detached"});
        assert.equal(await shell.locator(".msg").count(), others);
        await shell.locator(".folder", {hasText: "Trash"}).click();
        await shell.locator(".msg", {hasText: "Welcome aboard"}).click();
        await shell.locator(".reader-bar .icon-btn[title='Restore to Inbox']").click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {state: "detached"});
        await shell.locator(".folder", {hasText: "Inbox"}).click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')", {timeout: 15_000});
    });

    await check("right-click: copy in a message; paste, spelling and suggestions while writing", async () => {
        // The system's menu cannot be clicked from here, so record it instead of showing it.
        await app.evaluate(({Menu}) => {
            Menu.prototype.popup = function () {
                globalThis.lastMenu = this;
            };
        });
        const labels = async () => {
            for (let i = 0; i < 30; i++) {
                const l = await app.evaluate(() => globalThis.lastMenu?.items.filter((x) => x.type !== "separator").map((x) => [x.label, x.enabled]));
                if (l) return Object.fromEntries(l);
                await sleep(100);
            }
            throw new Error("no menu");
        };
        const choose = (label) =>
            app.evaluate((_e, l) => {
                const item = globalThis.lastMenu.items.find((x) => x.label === l);
                globalThis.lastMenu = null;
                item.click();
            }, label);
        const clipboard = () => app.evaluate(({clipboard}) => clipboard.readText());

        // This is the real clipboard: put back what was on it afterwards.
        await app.evaluate(async ({clipboard, ClipboardItem}) => {
            const copy = async (item) => new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async (t) => [t, await item.getType(t)]))));
            globalThis.savedClipboard = await Promise.all((await clipboard.read()).filter((item) => item.types.length).map(copy)); // an empty clipboard has an item without types
            await clipboard.writeText("pasted words");
        });
        await shell.locator(".msg", {hasText: "Quarterly report"}).click();
        const word = shell.frameLocator(".body-frame").locator("b", {hasText: "attached"});
        await word.dblclick();
        await word.click({button: "right"});
        const inMessage = await labels();
        assert.deepEqual([inMessage["Copy"], inMessage["Select all"], "Paste" in inMessage], [true, true, false]);
        await choose("Copy");
        for (let i = 0; i < 20 && !/attached/.test(await clipboard()); i++) await sleep(100);
        assert.equal((await clipboard()).trim(), "attached");

        // Off by default on Linux, where the dictionary has to be downloaded: switch it on as a user would.
        await shell.evaluate(() => window.cs.invoke("prefs:set", {privacy: {spellcheck: true}}));
        const opened = app.waitForEvent("window");
        await shell.locator("button", {hasText: /^Write$/}).click();
        const compose = await opened;
        const editor = compose.locator(".editor");
        await editor.click();
        let menu = {};
        // Linux downloads the dictionary first, and text typed before that may stay unchecked: type it again each time.
        for (let i = 0; i < 40 && !("hello" in menu); i++) {
            await editor.fill("");
            await compose.keyboard.type("helllo ");
            await sleep(400);
            await editor.click({button: "right", position: {x: 22, y: 22}});
            menu = await labels();
            if (!("hello" in menu)) await app.evaluate(() => void (globalThis.lastMenu = null));
        }
        if (!("hello" in menu)) {
            const state = await app.evaluate(({BrowserWindow}) => {
                const s = BrowserWindow.getAllWindows()[0].webContents.session;
                return {languages: s.getSpellCheckerLanguages(), enabled: s.isSpellCheckerEnabled()};
            });
            const dir = path.join(profile, "Dictionaries");
            const files = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => `${f} ${fs.statSync(path.join(dir, f)).size}`) : null;
            throw new Error(`no suggestion: ${JSON.stringify({...state, files, spellingEvents: await app.evaluate(() => globalThis.spellingEvents), menu: Object.keys(menu), text: await editor.innerText()})}`);
        }
        for (const l of ["hello", "Add to dictionary", "Cut", "Copy", "Paste", "Paste without formatting", "Select all", "Spelling"]) assert.ok(l in menu, l);
        await choose("hello");
        for (let i = 0; i < 20 && !/hello/.test(await editor.innerText()); i++) await sleep(100);
        assert.match(await editor.innerText(), /hello/);
        await compose.keyboard.press("End");
        await editor.click({button: "right"});
        await labels();
        await choose("Paste");
        for (let i = 0; i < 20 && !/attached/.test(await editor.innerText()); i++) await sleep(100);
        assert.match(await editor.innerText(), /attached/);
        await app.evaluate(({clipboard}) => (globalThis.savedClipboard.length ? clipboard.write(globalThis.savedClipboard) : clipboard.clear()));
        await editor.fill("");
        await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("compose.html")).destroy());
    });

    await check("theme switch recolours the window", async () => {
        const before = await shell.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--c-reader"));
        await shell.click("#btn-theme");
        await sleep(500);
        const after = await shell.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--c-reader"));
        assert.notEqual(before, after);
        await shell.screenshot({path: path.join(out, "main-window-dark.png")});
    });

    await check("attachments can open in the preview column (setting)", async () => {
        const views = () => app.evaluate(({webContents}) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith("cstation://viewer/")).length);
        const before = await views();
        await shell.evaluate(() => window.cs.invoke("prefs:set", {reading: {attachmentView: "inline"}}));
        // Opening and closing settings makes the page read the new preference, as for a user.
        await shell.click("#btn-settings");
        await shell.waitForSelector("#settings:not([hidden])");
        await shell.click("#btn-settings");
        await shell.waitForSelector("#mail:not([hidden])");
        const windows = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length);
        await shell.locator(".msg", {hasText: "Quarterly report"}).click();
        await shell.locator(".att .a-name", {hasText: "numbers.csv"}).click();
        await shell.waitForSelector(".att-host");
        const inlineState = () =>
            app.evaluate(async ({BrowserWindow}) => {
                for (const w of BrowserWindow.getAllWindows())
                    for (const v of w.contentView.children) {
                        if (!v.webContents?.getURL().startsWith("cstation://viewer/")) continue;
                        const page = await v.webContents.executeJavaScript(`({name: document.getElementById("file-name").textContent, busy: document.getElementById("overlay").classList.contains("show")})`);
                        return {...page, bounds: v.getBounds()};
                    }
                return null;
            });
        let st = null;
        for (let i = 0; i < 60 && !(st?.name === "numbers.csv" && !st.busy); i++) {
            await sleep(250);
            st = await inlineState();
        }
        assert.equal(st?.name, "numbers.csv");
        assert.equal(st.busy, false, "the attachment is rendered");
        const box = await shell.locator(".att-host").boundingBox();
        assert.ok(Math.abs(st.bounds.x - box.x) <= 1 && Math.abs(st.bounds.width - box.width) <= 1 && Math.abs(st.bounds.height - box.height) <= 1, "drawn over the preview column");
        assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length), windows, "no extra window");
        const png = await app.evaluate(async ({BrowserWindow}) => {
            for (const w of BrowserWindow.getAllWindows()) for (const v of w.contentView.children) if (v.webContents?.getURL().startsWith("cstation://viewer/")) return (await v.webContents.capturePage()).toPNG().toString("base64");
            return "";
        });
        fs.writeFileSync(path.join(out, "attachment-inline.png"), Buffer.from(png, "base64"));
        await shell.click(".att-back");
        await shell.waitForSelector(".body-frame");
        for (let i = 0; i < 20 && (await views()) > before; i++) await sleep(100);
        assert.equal(await views(), before, "the viewer is released");
        // Choosing another message releases it too.
        await shell.locator(".att .a-name", {hasText: "numbers.csv"}).click();
        await shell.waitForSelector(".att-host");
        await shell.locator(".msg", {hasText: "Welcome aboard"}).click();
        await shell.waitForSelector(".body-frame");
        for (let i = 0; i < 20 && (await views()) > before; i++) await sleep(100);
        assert.equal(await views(), before, "the viewer is released when the message changes");
    });

    await check("Gmail sections: Primary first, the others one click away", async () => {
        assert.ok(await shell.locator("#sections").isHidden(), "an ordinary IMAP account has no sections row");
        await shell.evaluate(
            ([imapPort, smtpPort]) =>
                window.cs.invoke("accounts:add-imap", {
                    email: "dana@example.org",
                    name: "Sections Test",
                    password: "testpass",
                    settings: {imapHost: "localhost", imapPort, imapSecurity: "tls", smtpHost: "localhost", smtpPort, smtpSecurity: "tls", username: "testuser", saveSent: false, folders: {sent: "", drafts: "", trash: ""}},
                }),
            [gmailLikePort, smtpPort],
        );
        const acct = shell.locator(".acct", {hasText: "dana@example.org"});
        await acct.click();
        const subjects = () => shell.locator(".msg .m-subject").allInnerTexts();
        const tab = (name) => shell.locator(".section", {hasText: name});
        await shell.waitForSelector(".msg:has-text('Weekend plans')", {timeout: 15_000});
        await tab("Promotions").waitFor();
        assert.deepEqual(await subjects(), ["Weekend plans"]);
        assert.deepEqual(await shell.locator(".section").allInnerTexts(), ["Primary", "Promotions", "Social", "Updates", "Forums"]);
        assert.equal(await tab("Promotions").locator(".dot").count(), 1);
        assert.equal(await tab("Updates").locator(".dot").count(), 0);
        // Promotions has an unread message too, but only Primary counts.
        assert.equal((await shell.locator(".folder[aria-current='page'] .badge").innerText()).trim(), "1");
        await shell.screenshot({path: path.join(out, "sections.png")});
        await tab("Promotions").click();
        await shell.waitForSelector(".msg:has-text('20% off everything')");
        assert.deepEqual(await subjects(), ["20% off everything"]);
        await shell.locator(".folder[aria-current='page']", {hasText: "Inbox"}).click();
        await shell.waitForSelector(".msg:has-text('Weekend plans')");
        assert.equal(await tab("Primary").getAttribute("aria-current"), "true");
        await shell.waitForFunction(() => !document.querySelector(".section .dot"), null, {timeout: 5000});
        await shell.locator(".search input").fill("statement");
        await shell.waitForSelector(".msg:has-text('Your statement is ready')", {timeout: 10_000});
        assert.equal(await shell.locator(".section[aria-current]").count(), 0);
        await tab("Social").click();
        await shell.waitForSelector(".msg:has-text('new follower')");
        assert.equal(await shell.locator(".search input").inputValue(), "");
    });

    await check("stars on rows, the filter button, and a Starred folder above Trash", async () => {
        const subjects = () => shell.locator(".msg .m-subject").allInnerTexts();
        const filter = async (name) => {
            await shell.locator("#filter-btn").click();
            await shell.locator(".ctx-item[role=menuitemradio]", {hasText: new RegExp(`^${name}$`)}).click();
        };
        const plain = shell.locator(".acct", {hasText: "testuser@example.com"});
        assert.ok(!(await plain.locator(".folder .label").allInnerTexts()).includes("Starred"), "only where the server has such a folder");
        const acct = shell.locator(".acct", {hasText: "dana@example.org"});
        assert.deepEqual(await acct.locator(".folder .label").allInnerTexts(), ["Inbox", "Sent", "Drafts", "Starred", "Trash"]);

        await plain.locator(".folder", {hasText: "Inbox"}).click();
        const row = shell.locator(".msg", {hasText: "Welcome aboard"});
        await row.waitFor();
        const total = await shell.locator(".msg").count();
        await row.locator(".m-star").click();
        await row.locator(".m-star.on").waitFor();
        assert.equal(await shell.locator(".msg[aria-selected=true]").count(), 0, "the star does not open the message");
        await filter("Starred");
        await shell.waitForFunction(() => document.querySelectorAll(".msg").length === 1);
        assert.deepEqual(await subjects(), ["Welcome aboard"]);
        assert.equal((await shell.locator("#filter-btn").innerText()).trim(), "Starred");
        await shell.screenshot({path: path.join(out, "filter.png")});
        await filter("All");
        await shell.waitForFunction((n) => document.querySelectorAll(".msg").length === n, total);

        // Reading a message must not make it vanish from "Unread" while it is open.
        await shell.evaluate(async () => {
            const a = (await window.cs.invoke("accounts:list")).find((x) => x.email === "testuser@example.com");
            const m = (await window.cs.invoke("mail:list", a.id, "inbox", null, "", false, null)).items.find((x) => x.subject === "Lunch on Friday?");
            await window.cs.invoke("mail:mark", a.id, "inbox", [m.id], true);
        });
        await filter("Unread");
        await shell.locator(".msg", {hasText: "Lunch on Friday?"}).click();
        await shell.locator(".msg:not(.unread)", {hasText: "Lunch on Friday?"}).waitFor();
        await shell.locator(".list-title .icon-btn[title='Check for new mail']").click();
        await sleep(1500);
        assert.ok((await subjects()).includes("Lunch on Friday?"));
        assert.equal(await shell.locator(".reader-subject").innerText(), "Lunch on Friday?");

        await acct.locator(".folder", {hasText: "Starred"}).click();
        await shell.waitForSelector(".msg:has-text('Flight tickets')");
        assert.equal(await shell.locator("#filter-btn").innerText(), "", "another folder starts unfiltered");
        await shell.locator("#filter-btn").click();
        assert.deepEqual(await shell.locator(".ctx-item").allInnerTexts(), ["All", "Unread", "Read"]);
        await shell.screenshot({path: path.join(out, "starred.png")});
        await shell.keyboard.press("Escape");
        await shell.locator(".msg .m-star").click();
        await shell.waitForSelector(".msg", {state: "detached"});
        await shell.locator(".list-note", {hasText: "Starred is empty."}).waitFor();
    });

    await check("each row: tick box, read/unread, star, bin; select all and the actions beside it", async () => {
        const plain = shell.locator(".acct", {hasText: "testuser@example.com"});
        await plain.locator(".folder", {hasText: "Inbox"}).click();
        await shell.waitForSelector(".msg:has-text('Welcome aboard')");
        const order = await shell
            .locator(".msg")
            .first()
            .locator(".m-acts > *")
            .evaluateAll((els) => els.map((e) => ["m-check", "m-read", "m-star", "m-del"].find((c) => e.classList.contains(c)) ?? e.className));
        assert.deepEqual(order, ["m-check", "m-read", "m-star", "m-del"]);
        assert.ok(await shell.locator("#sections").isHidden(), "no sections here");
        assert.ok(await shell.locator("#select-all").isVisible(), "a slim row with only the select-all box");

        const row = shell.locator(".msg", {hasText: "Welcome aboard"});
        const unread = await row.evaluate((e) => e.classList.contains("unread"));
        await row.locator(".m-read").click();
        await shell.locator(`.msg${unread ? ":not(.unread)" : ".unread"}`, {hasText: "Welcome aboard"}).waitFor();
        await row.locator(".m-read").click();
        await shell.locator(`.msg${unread ? ".unread" : ":not(.unread)"}`, {hasText: "Welcome aboard"}).waitFor();

        const total = await shell.locator(".msg").count();
        await shell.locator(".msg").nth(0).locator(".m-check").check();
        assert.ok(await shell.locator("#bulk").isHidden(), "one ticked message uses its own row icons");
        await shell.locator(".msg").nth(1).locator(".m-check").check();
        await shell.locator("#bulk:not([hidden])").waitFor();
        assert.equal((await shell.locator("#bulk .count").innerText()).trim(), "2 selected");
        assert.equal(await shell.locator("#select-all").evaluate((e) => e.indeterminate), true);
        await shell.locator("#select-all").click();
        assert.equal(await shell.locator(".msg.checked").count(), total);
        assert.equal((await shell.locator("#bulk .count").innerText()).trim(), `${total} selected`);
        await shell.screenshot({path: path.join(out, "select-all.png")});
        await shell.locator("#bulk .icon-btn[title='Clear selection']").click();
        assert.equal(await shell.locator(".msg.checked").count(), 0);
        assert.ok(await shell.locator("#bulk").isHidden());

        // Several deleted at once: the rest stays, nothing comes back, Restore from Trash brings them back.
        await row.locator(".m-check").check();
        await shell.locator(".msg", {hasText: "Quarterly report"}).locator(".m-check").check();
        await shell.locator("#bulk .m-del").click();
        await shell.waitForFunction(() => document.querySelectorAll(".msg").length === 1);
        await sleep(1500); // the list is topped up once
        assert.deepEqual(await shell.locator(".msg .m-subject").allInnerTexts(), ["Lunch on Friday?"]);
        await plain.locator(".folder", {hasText: "Trash"}).click();
        await shell.waitForFunction(() => document.querySelectorAll(".msg").length === 2, null, {timeout: 15_000});
        await shell.locator("#select-all").click();
        await shell.locator("#bulk .icon-btn[title='Restore to Inbox']").click();
        await shell.waitForSelector(".msg", {state: "detached"});
        await plain.locator(".folder", {hasText: "Inbox"}).click();
        await shell.waitForFunction((n) => document.querySelectorAll(".msg").length === n, total, {timeout: 15_000});
    });

    await check("preview header with To and Cc; links say where they go and open in the browser", async () => {
        const acct = shell.locator(".acct", {hasText: "dana@example.org"});
        await acct.locator(".folder", {hasText: "Inbox"}).click();
        await shell.locator(".section", {hasText: "Updates"}).click();
        await shell.locator(".msg", {hasText: "Team update"}).click();
        await shell.waitForSelector(".reader-subject:has-text('Team update')");
        const from = await shell.locator(".reader-meta .v.from").boundingBox();
        const [kFrom, kCc] = [await shell.locator(".reader-meta .k", {hasText: "From"}).boundingBox(), await shell.locator(".reader-meta .k", {hasText: "Cc"}).boundingBox()];
        assert.ok(from.width > 150 && from.height < 40, `sender has room: ${JSON.stringify(from)}`);
        assert.ok(Math.abs(kCc.x - kFrom.x) < 2 && kCc.y > kFrom.y, "Cc sits under From");
        await shell.screenshot({path: path.join(out, "preview-header.png")});

        // With sections, ticking two puts the actions in the sections' place.
        for (const subject of ["Team update", "Your statement is ready"]) await shell.locator(".msg", {hasText: subject}).locator(".m-check").check();
        assert.ok(await shell.locator("#sections").isHidden());
        await shell.screenshot({path: path.join(out, "selected-two.png")});
        await shell.locator("#bulk .icon-btn[title='Clear selection']").click();
        assert.ok(await shell.locator("#sections").isVisible());

        await app.evaluate(({shell}) => {
            globalThis.opened = [];
            shell.openExternal = async (url) => void globalThis.opened.push(url);
        });
        const body = shell.frameLocator(".body-frame");
        const hint = shell.locator(".link-hint");
        await body.locator("a", {hasText: "the plan"}).hover();
        await shell.locator(".link-hint:not([hidden])").waitFor();
        assert.match(await hint.innerText(), /https:\/\/example\.com\/plan[\s\S]*Click to open in your browser/);
        await shell.screenshot({path: path.join(out, "link-hint.png")});
        await body.locator("a", {hasText: "write to Anna"}).hover();
        await shell.waitForFunction(() => /Click to write to anna@example\.com/.test(document.querySelector(".link-hint")?.textContent ?? ""));
        await shell.mouse.move(5, 200);
        await shell.locator(".link-hint[hidden]").waitFor({state: "attached"});
        await body.locator("a", {hasText: "the plan"}).click();
        for (let i = 0; i < 30 && !(await app.evaluate(() => globalThis.opened.length)); i++) await sleep(100);
        assert.deepEqual(await app.evaluate(() => globalThis.opened), ["https://example.com/plan"], "a plain click opens the browser");
    });

    await check("writing: font and size pickers; the font goes out with the message", async () => {
        await shell.locator(".acct", {hasText: "testuser@example.com"}).locator(".folder", {hasText: "Inbox"}).click();
        const opened = app.waitForEvent("window");
        await shell.locator("button", {hasText: /^Write$/}).click();
        const c = await opened;
        await c.waitForSelector(".editor");
        const fonts = await c.locator(".c-font option").allInnerTexts();
        for (const f of ["Default font", "Inter", "Albert Sans (no Russian letters)", "Hanken Grotesk (no Russian letters)"]) assert.ok(fonts.includes(f), f);
        await c.locator('input[aria-label="To"]').fill("Font Test <font@example.com>");
        await c.locator('input[aria-label="Subject"]').fill("Font check");
        await c.locator(".editor").click();
        await c.keyboard.type("In Albert Sans.");
        await c.locator(".c-font").selectOption("albert-sans");
        await c.locator(".c-size").selectOption("12");
        assert.match(await c.locator(".editor").evaluate((e) => getComputedStyle(e).fontFamily), /Albert Sans/);
        assert.equal(await c.locator(".editor").evaluate((e) => getComputedStyle(e).fontSize), "16px");
        await c.screenshot({path: path.join(out, "compose-fonts.png")});
        const before = sent.length;
        const closed = c.waitForEvent("close", {timeout: 20_000});
        await c.locator(".btn.primary", {hasText: "Send"}).click();
        await closed;
        assert.equal(sent.length, before + 1);
        const {simpleParser} = require("mailparser");
        const html = (await simpleParser(sent.at(-1).raw)).html;
        assert.match(html, /<div class="cs-body"[^>]*style="font-family: 'Albert Sans', Arial, sans-serif; font-size: 12pt">.*In Albert Sans\./s);
    });

    await check("X hides the window in the tray; minimise keeps it on the taskbar (Windows)", async () => {
        await shell.evaluate(() => window.cs.invoke("prefs:set", {tray: {enabled: true, closeToTray: true, minimizeToTray: true}}));
        const r = await app.evaluate(async ({BrowserWindow}) => {
            const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes("/renderer/index.html"));
            const e = {prevented: false, preventDefault() {
                this.prevented = true;
            }};
            w.emit("close", e);
            await new Promise((r) => setTimeout(r, 800));
            const closed = {prevented: e.prevented, visible: w.isVisible(), minimized: w.isMinimized()};
            w.show();
            await new Promise((r) => setTimeout(r, 500));
            w.minimize();
            await new Promise((r) => setTimeout(r, 800));
            const minimised = {visible: w.isVisible(), minimized: w.isMinimized()};
            w.restore();
            w.show();
            await new Promise((r) => setTimeout(r, 500));
            return {...closed, minimised};
        });
        if (!r.prevented) return console.log("       (no tray on this desktop: nothing to check)");
        // Electron calls a minimised window "not visible" on Windows; a hidden one is not minimised.
        assert.deepEqual([r.visible, r.minimized], [false, false], `X hides it in the tray: ${JSON.stringify(r)}`);
        if (process.platform !== "linux") assert.equal(r.minimised.minimized, true, `minimise keeps it on the taskbar: ${JSON.stringify(r)}`);
        await shell.evaluate(() => window.cs.invoke("prefs:set", {tray: {closeToTray: false, minimizeToTray: false}}));
    });

    await check("no errors in the app pages", async () => {
        // Pasting formatted text: the page policy drops its inline styles and says so.
        const relevant = consoleErrors.filter((e) => !/favicon|ERR_BLOCKED_BY_CLIENT|compose\.html: Applying inline style violates/.test(e));
        assert.equal(relevant.join(" // "), "");
    });

    // Windows locks some files while the app runs, so look again (at every file) once it has quit.
    const scan = (allowLocked) => {
        const walk = (d) => fs.readdirSync(d, {withFileTypes: true}).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []));
        const files = walk(profile);
        assert.ok(files.some((f) => path.basename(f) === "accounts.json"), "the profile was found");
        for (const f of files) {
            let data;
            try {
                data = fs.readFileSync(f);
            } catch (e) {
                if (allowLocked && ["EBUSY", "EPERM", "EACCES", "ENOENT"].includes(e.code)) continue;
                throw e;
            }
            for (const secret of ["testpass", "Friday works for me", "Hello from Alice"])
                for (const enc of ["utf8", "utf16le"]) assert.ok(!data.includes(Buffer.from(secret, enc)), `"${secret}" found in ${path.relative(profile, f)}`);
        }
    };
    await check("no password or message text on disk while running", async () => scan(true));
    await app.close();
    await check("no password or message text in any file after quitting", async () => scan(false));
} finally {
    await app.close().catch(() => undefined);
    imap.close?.();
    gmailLike.close?.();
    smtp.close();
    fs.rmSync(tmp, {recursive: true, force: true});
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
