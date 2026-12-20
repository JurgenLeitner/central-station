// Integration test: the IMAP/SMTP provider against a local scriptable IMAP server
// (hoodiecrow-imap) and SMTP server (smtp-server), both over TLS with a throw-away
// certificate. Runs on Linux and macOS (needs openssl); skipped elsewhere.
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {test} from "node:test";

import {withSections} from "../gmail-like.mjs";

const require = createRequire(import.meta.url);
const dist = path.resolve(import.meta.dirname, "..", "..", "dist", "main");

// Re-run this file with the test certificate trusted (Node reads NODE_EXTRA_CA_CERTS only at start-up).
if (!process.env["CS_IMAP_TEST_CHILD"]) {
    const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
    test("IMAP integration", {skip: !hasOpenssl && "openssl not available"}, () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-imap-"));
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem")], {stdio: "ignore"});
        const r = spawnSync(process.execPath, ["--test", import.meta.filename], {
            env: {...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_TEST_CONTEXT")), CS_IMAP_TEST_CHILD: dir, NODE_EXTRA_CA_CERTS: path.join(dir, "cert.pem")},
            encoding: "utf8",
        });
        fs.rmSync(dir, {recursive: true, force: true});
        if (r.status !== 0) assert.fail(`${r.stdout}\n${r.stderr}`);
    });
} else {
    const dir = process.env["CS_IMAP_TEST_CHILD"];
    const credentials = {key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem"))};
    const hoodiecrow = require("hoodiecrow-imap");
    const {SMTPServer} = require("smtp-server");
    const {ImapProvider} = require(path.join(dist, "providers", "imap.js"));
    const {buildMessage, parseMessage} = require(path.join(dist, "mime.js"));

    const msg = (from, subject, body, extra = "") =>
        `From: ${from}\r\nTo: Test User <testuser@example.com>\r\nSubject: ${subject}\r\nDate: Thu, 17 Dec 2026 10:00:00 +0000\r\nMessage-ID: <${Math.random().toString(36).slice(2)}@example.com>\r\nMIME-Version: 1.0\r\n${extra}Content-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;

    const imap = hoodiecrow({
        secureConnection: true,
        credentials,
        plugins: ["IDLE", "SPECIAL-USE", "UIDPLUS", "MOVE", "ID", "ENABLE", "UNSELECT", "LITERALPLUS"],
        storage: {
            INBOX: {
                messages: [
                    {raw: msg("Alice <alice@example.com>", "Hello one", "First message"), flags: ["\\Seen"]},
                    {raw: msg("Bob <bob@example.com>", "Hello two", "Second message")},
                    {raw: msg("Carol <carol@example.com>", "Hello three", "Third message")},
                ],
            },
            "": {
                separator: "/",
                folders: {
                    Sent: {"special-use": "\\Sent", messages: []},
                    Drafts: {"special-use": "\\Drafts", messages: []},
                    Trash: {"special-use": "\\Trash", messages: []},
                },
            },
        },
    });
    const sent = [];
    const smtp = new SMTPServer({
        secure: true,
        ...credentials,
        authOptional: false,
        onAuth: (auth, _s, cb) => (auth.username === "testuser" && auth.password === "testpass" ? cb(null, {user: "testuser"}) : cb(new Error("Invalid login"))),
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

    const listen = (srv) => new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv.server.address().port)));
    const imapPort = await new Promise((resolve) => imap.listen(0, "127.0.0.1", () => resolve(imap.server.address().port)));
    const smtpPort = await listen(smtp);

    const settings = {imapHost: "localhost", imapPort, imapSecurity: "tls", smtpHost: "localhost", smtpPort, smtpSecurity: "tls", username: "testuser", saveSent: true, folders: {sent: "", drafts: "", trash: ""}};
    const provider = new ImapProvider("acc1", "testuser@example.com", "Test User", settings, "testpass");

    test.after(async () => {
        await provider.close();
        imap.close?.();
        smtp.close();
    });

    test("verifies IMAP and SMTP", async () => {
        await provider.verify();
    });

    test("rejects a wrong password", async () => {
        const bad = new ImapProvider("acc2", "testuser@example.com", "", settings, "nope");
        await assert.rejects(bad.verify(), (e) => e.name === "AuthError");
        await bad.close();
    });

    test("counts and lists the inbox newest first", async () => {
        const c = await provider.counts();
        assert.equal(c.inbox.total, 3);
        assert.equal(c.inbox.unread, 2);
        const page = await provider.list("inbox", null, "");
        assert.deepEqual(page.items.map((m) => m.subject), ["Hello three", "Hello two", "Hello one"]);
        assert.equal(page.items[2].unread, false);
        assert.equal(page.items[0].from[0].address, "carol@example.com");
    });

    test("searches", async () => {
        const page = await provider.list("inbox", null, "two");
        assert.deepEqual(page.items.map((m) => m.subject), ["Hello two"]);
    });

    test("fetches and parses a message", async () => {
        const page = await provider.list("inbox", null, "");
        const raw = await provider.fetchRaw("inbox", page.items[1].id);
        const parsed = await parseMessage(raw);
        assert.equal(parsed.subject, "Hello two");
        assert.match(parsed.text, /Second message/);
    });

    test("marks read and unread", async () => {
        const page = await provider.list("inbox", null, "");
        await provider.setUnread("inbox", [page.items[0].id], false);
        assert.equal((await provider.counts()).inbox.unread, 1);
        await provider.setUnread("inbox", [page.items[0].id], true);
        assert.equal((await provider.counts()).inbox.unread, 2);
    });

    test("stars, and filters by unread, read and starred", async () => {
        const subjects = async (...a) => (await provider.list("inbox", null, ...a)).items.map((m) => m.subject);
        const all = (await provider.list("inbox", null, "")).items;
        const id = all.find((m) => m.subject === "Hello two").id;
        assert.deepEqual(await subjects("", undefined, "starred"), []);
        await provider.setStarred("inbox", [id], true);
        assert.deepEqual(await subjects("", undefined, "starred"), ["Hello two"]);
        assert.equal((await provider.list("inbox", null, "")).items.find((m) => m.id === id).starred, true);
        assert.deepEqual(await subjects("", undefined, "unread"), ["Hello three", "Hello two"]);
        assert.deepEqual(await subjects("", undefined, "read"), ["Hello one"]);
        assert.deepEqual(await subjects("two", undefined, "unread"), ["Hello two"], "a filter also narrows a search");
        assert.deepEqual(await subjects("two", undefined, "read"), []);
        await provider.setStarred("inbox", [id], false);
        assert.deepEqual(await subjects("", undefined, "starred"), []);
        assert.equal((await provider.counts()).starred, undefined, "no Starred folder on an ordinary server");
        await assert.rejects(provider.list("starred", null, ""), /Show in IMAP/);
    });

    test("moves to Trash, restores and deletes forever", async () => {
        const page = await provider.list("inbox", null, "");
        const id = page.items.find((m) => m.subject === "Hello one").id;
        await provider.trash("inbox", [id]);
        let c = await provider.counts();
        assert.equal(c.inbox.total, 2);
        assert.equal(c.trash.total, 1);
        const trash = await provider.list("trash", null, "");
        await provider.restore([trash.items[0].id]);
        c = await provider.counts();
        assert.equal(c.inbox.total, 3);
        assert.equal(c.trash.total, 0);
        const again = (await provider.list("inbox", null, "")).items.find((m) => m.subject === "Hello one").id;
        await provider.trash("inbox", [again]);
        const t2 = await provider.list("trash", null, "");
        await provider.deleteForever("trash", [t2.items[0].id]);
        assert.equal((await provider.counts()).trash.total, 0);
    });

    test("saves, replaces and deletes a draft", async () => {
        const data = {accountId: "acc1", to: "dave@example.com", cc: "", bcc: "", subject: "Draft one", html: "<p>Hi</p>", text: "Hi", plain: false, attachments: [], inReplyTo: "", references: [], draftId: null};
        const built = await buildMessage(data, {name: "Test User", address: "testuser@example.com"}, true);
        const id1 = await provider.saveDraft(built.raw, null);
        assert.ok(id1);
        const built2 = await buildMessage({...data, subject: "Draft two"}, {name: "Test User", address: "testuser@example.com"}, true);
        const id2 = await provider.saveDraft(built2.raw, id1);
        const drafts = await provider.list("drafts", null, "");
        assert.deepEqual(drafts.items.map((m) => m.subject), ["Draft two"]);
        assert.equal(drafts.items[0].id, id2);
        await provider.deleteDraft(id2);
        assert.equal((await provider.list("drafts", null, "")).items.length, 0);
    });

    test("sends over SMTP and keeps a copy in Sent", async () => {
        const data = {accountId: "acc1", to: "Erin <erin@example.com>", cc: "frank@example.com", bcc: "grace@example.com", subject: "Sent test", html: "<p>Hello <b>Erin</b></p>", text: "Hello Erin", plain: false, attachments: [{name: "note.txt", mime: "text/plain", data: new Uint8Array(Buffer.from("attached"))}], inReplyTo: "", references: [], draftId: null};
        const built = await buildMessage(data, {name: "Test User", address: "testuser@example.com"}, false);
        await provider.send({raw: built.raw, recipients: built.recipients, from: "testuser@example.com"});
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0].to.sort(), ["erin@example.com", "frank@example.com", "grace@example.com"]);
        assert.doesNotMatch(sent[0].raw, /^Bcc:/im, "Bcc must not be in the sent headers");
        const sentList = await provider.list("sent", null, "");
        assert.deepEqual(sentList.items.map((m) => m.subject), ["Sent test"]);
        assert.equal(sentList.items[0].hasAttachments, true);
    });

    test("new mail is pushed without opening a folder first", async () => {
        const fresh = new ImapProvider("acc3", "testuser@example.com", "", settings, "testpass");
        try {
            await fresh.verify();
            assert.deepEqual((await fresh.poll()).newInbox, []);
            const pushed = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("no push within 30 s")), 30_000);
                fresh.onChange = (folder) => {
                    clearTimeout(timer);
                    resolve(folder);
                };
            });
            await new Promise((r) => setTimeout(r, 1000)); // let the Inbox open
            imap.appendMessage("INBOX", [], false, msg("Dan <dan@example.com>", "Pushed", "Just arrived"));
            assert.equal(await pushed, "inbox");
            assert.deepEqual((await fresh.poll()).newInbox.map((m) => m.subject), ["Pushed"]);
        } finally {
            await fresh.close();
        }
    });

    test("on a Gmail-like server, deleting a draft leaves no copy behind", async () => {
        const special = (use) => ({"special-use": use, messages: []});
        const gm = hoodiecrow({
            secureConnection: true,
            credentials,
            plugins: ["IDLE", "SPECIAL-USE", "UIDPLUS", "MOVE", "ID", "ENABLE", "UNSELECT", "LITERALPLUS", "X-GM-EXT-1"],
            storage: {INBOX: {messages: []}, "": {separator: "/", folders: {"[Gmail]": {flags: ["\\Noselect"], folders: {"Sent Mail": special("\\Sent"), Drafts: special("\\Drafts"), Starred: {"special-use": "\\Flagged", messages: [{raw: msg("Ann <ann@example.com>", "Keep this", "x"), flags: ["\\Flagged"]}]}, Trash: special("\\Trash")}}}}},
        });
        const port = await new Promise((resolve) => gm.listen(0, "127.0.0.1", () => resolve(gm.server.address().port)));
        const p = new ImapProvider("acc4", "testuser@example.com", "", {...settings, imapPort: port, saveSent: false}, "testpass");
        try {
            const c = await p.connection();
            const moves = [];
            const move = c.messageMove.bind(c);
            c.messageMove = (range, to, o) => (moves.push(to), move(range, to, o));
            assert.equal((await p.counts()).starred.total, 1);
            assert.deepEqual((await p.list("starred", null, "")).items.map((m) => [m.subject, m.folder, m.starred]), [["Keep this", "starred", true]]);
            const raw = Buffer.from(msg("Test <testuser@example.com>", "Draft", "Text"));
            const first = await p.saveDraft(raw, null);
            const second = await p.saveDraft(raw, first);
            assert.deepEqual(moves, ["[Gmail]/Trash"], "the old draft goes through Trash");
            let n = await p.counts();
            assert.deepEqual([n.drafts.total, n.trash.total], [1, 0]);
            await p.deleteDraft(second);
            n = await p.counts();
            assert.deepEqual([n.drafts.total, n.trash.total], [0, 0]);
            await p.send({raw, recipients: ["erin@example.com"], from: "testuser@example.com"});
            assert.equal((await p.counts()).sent.total, 0, "Gmail files sent mail itself");
        } finally {
            await p.close();
            gm.close?.();
        }
    });

    test("Gmail's inbox sections: Primary is the rest, and only other mail is filed away", async () => {
        const special = (use) => ({"special-use": use, messages: []});
        const inSection = (s) => `X-Test-Section: ${s}\r\n`;
        const gmailLike = () =>
            hoodiecrow({
                secureConnection: true,
                credentials,
                plugins: ["IDLE", "SPECIAL-USE", "UIDPLUS", "MOVE", "ID", "ENABLE", "UNSELECT", "LITERALPLUS", "X-GM-EXT-1"],
                storage: {
                    INBOX: {
                        messages: [
                            {raw: msg("Ann <ann@example.com>", "Personal 1", "x"), flags: ["\\Seen"]},
                            {raw: msg("Shop <shop@example.com>", "Sale", "x", inSection("promotions"))},
                            ...Array.from({length: 60}, (_, i) => ({raw: msg("Bank <bank@example.com>", `Update ${i + 1}`, "x", inSection("updates")), flags: ["\\Seen"]})),
                            {raw: msg("Ben <ben@example.com>", "Personal 2", "x")},
                        ],
                    },
                    "": {separator: "/", folders: {Sent: special("\\Sent"), Drafts: special("\\Drafts"), Trash: special("\\Trash")}},
                },
            });
        const start = (srv) => new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv.server.address().port)));
        const subjects = (page) => page.items.map((m) => m.subject);

        const gm = withSections(gmailLike());
        const p = new ImapProvider("acc5", "testuser@example.com", "", {...settings, imapPort: await start(gm)}, "testpass");
        try {
            const primary = await p.list("inbox", null, "", "primary");
            assert.equal(primary.section, "primary");
            assert.deepEqual(subjects(primary), ["Personal 2", "Personal 1"]);
            assert.deepEqual(subjects(await p.list("inbox", null, "", "promotions")), ["Sale"]);
            assert.deepEqual(subjects(await p.list("inbox", null, "", "forums")), []);
            assert.deepEqual(subjects(await p.list("inbox", null, "", "primary", "unread")), ["Personal 2"], "a filter stays within the section");
            assert.deepEqual(subjects(await p.list("inbox", null, "", "promotions", "read")), []);

            const read1 = await p.list("inbox", null, "", "updates", "read");
            assert.equal(read1.items.length, 50);
            await p.setUnread("inbox", [read1.items[0].id], true); // must not make paging skip anything
            assert.deepEqual(subjects(await p.list("inbox", read1.next, "", "updates", "read")), Array.from({length: 10}, (_, i) => `Update ${10 - i}`));
            await p.setUnread("inbox", [read1.items[0].id], false);

            const one = await p.list("inbox", null, "", "updates");
            assert.equal(one.items.length, 50);
            await p.trash("inbox", one.items.slice(0, 5).map((m) => m.id)); // must not make paging skip anything
            const two = await p.list("inbox", one.next, "", "updates");
            assert.deepEqual(subjects(two), Array.from({length: 10}, (_, i) => `Update ${10 - i}`));
            assert.equal(two.next, null);

            assert.deepEqual(subjects(await p.list("inbox", null, "Sale", "primary")), ["Sale"], "a search covers the whole Inbox");

            const s = await p.sections();
            assert.equal(s.primaryUnread, 1);
            assert.deepEqual(Object.keys(s.others), ["promotions", "updates"], "empty sections are left out");
            assert.deepEqual([s.others.promotions.unread, s.others.updates.unread], [true, false]);

            await p.poll();
            gm.appendMessage("INBOX", [], false, msg("Shop <shop@example.com>", "More sale", "x", inSection("promotions")));
            gm.appendMessage("INBOX", [], false, msg("Cat <cat@example.com>", "Personal 3", "x"));
            assert.deepEqual((await p.poll()).newInbox.map((m) => [m.subject, m.section]), [["More sale", "promotions"], ["Personal 3", undefined]]);
        } finally {
            await p.close();
            gm.close?.();
        }

        // A server that refuses the search: show everything rather than hide mail.
        const refuses = gmailLike();
        const q = new ImapProvider("acc6", "testuser@example.com", "", {...settings, imapPort: await start(refuses)}, "testpass");
        try {
            assert.equal(await q.sections(), null);
            const page = await q.list("inbox", null, "", "primary");
            assert.equal(page.section, undefined);
            assert.equal(page.total, 63);
        } finally {
            await q.close();
            refuses.close?.();
        }
        assert.equal(await provider.sections(), null, "ordinary IMAP servers have no sections");
    });

    test("empties Trash", async () => {
        const page = await provider.list("inbox", null, "");
        await provider.trash("inbox", page.items.map((m) => m.id));
        assert.equal((await provider.counts()).trash.total, page.items.length);
        assert.ok(page.items.length > 0);
        await provider.emptyTrash();
        assert.equal((await provider.counts()).trash.total, 0);
    });
}
