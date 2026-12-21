/** Message window: one message, opened by double-clicking it in the list. */

import type {ShellTheme, ShellToast} from "../shared/ipc.js";
import {FOLDERS, type Address, type FolderId, type MessageDetail} from "../shared/mail.js";
import {applyThemeVars, bridge, errorText, formatBytes, fullDate, h, icon, iconButton, invoke, showLinkHints} from "./dom.js";
import {setIcon} from "./icons.js";

const page = document.getElementById("page") as HTMLElement;
const [accountId = "", folderRaw = "", idRaw = ""] = location.hash.slice(1).split("/");
const folder = (FOLDERS as readonly string[]).includes(folderRaw) ? (folderRaw as FolderId) : "inbox";
const id = decodeURIComponent(idRaw);
let detail: MessageDetail | null = null;

const toast = (t: ShellToast): void => {
    const host = document.getElementById("toasts") as HTMLElement;
    const ic = h("span", {class: "t-icon"});
    setIcon(ic, t.kind === "success" ? "check" : t.kind === "error" ? "error" : t.kind === "warning" ? "warning" : "info");
    const el = h("div", {class: `toast ${t.kind}`}, ic, h("div", {class: "t-msg"}, t.message), iconButton("close", "Dismiss", () => el.remove()));
    host.append(el);
    setTimeout(() => el.remove(), 7000);
};

const fail = (e: unknown) => toast({kind: "error", message: errorText(e)});

const addrs = (label: string, list: Address[]): Node[] =>
    list.length
        ? [
              h("span", {class: "k"}, label),
              h("span", {class: "v"}, ...list.flatMap((a, i) => [i ? ", " : "", a.name ? h("span", null, a.name, " ", h("span", {class: "addr"}, `<${a.address}>`)) : h("span", null, a.address)])),
          ]
        : [];

const compose = (mode: "reply" | "reply-all" | "forward") => void invoke("window:compose", mode, accountId, folder, id).catch(fail);

const render = (d: MessageDetail): void => {
    document.title = d.subject || "(no subject)";
    const trash = d.folder === "trash";
    const sender = d.from[0];
    const bar = h(
        "div",
        {class: "reader-bar"},
        h("button", {class: "btn", on: {click: () => compose("reply")}}, icon("reply"), "Reply"),
        h("button", {class: "btn ghost", on: {click: () => compose("reply-all")}}, icon("replyAll"), "Reply all"),
        h("button", {class: "btn ghost", on: {click: () => compose("forward")}}, icon("forward"), "Forward"),
        h("span", {class: "spacer"}),
        iconButton("markUnread", "Mark as unread", () =>
            void invoke("mail:mark", accountId, folder, [id], true)
                .then(() => toast({kind: "success", message: "Marked as unread."}))
                .catch(fail),
        ),
        trash
            ? iconButton("restore", "Restore to Inbox", () =>
                  void invoke("mail:restore", accountId, [id])
                      .then(() => invoke("window:close"))
                      .catch(fail),
              )
            : null,
        iconButton(trash ? "deleteForever" : "trash", trash ? "Delete forever" : "Delete", () => {
            const p = trash ? invoke<boolean>("mail:delete-forever", accountId, folder, [id]) : invoke("mail:trash", accountId, folder, [id]).then(() => true);
            void p.then((done) => done && invoke("window:close")).catch(fail);
        }),
    );
    const banner =
        d.blockedImages > 0 && !d.imagesShown
            ? h(
                  "div",
                  {class: "images-banner", style: {"margin-top": "0"}},
                  icon("image"),
                  h("span", null, `${d.blockedImages} linked picture${d.blockedImages === 1 ? "" : "s"} blocked for your privacy.`),
                  h("button", {class: "btn", on: {click: () => void load(true)}}, "Show pictures"),
                  sender ? h("button", {class: "btn ghost", on: {click: () => void invoke("mail:trust-sender", sender.address).then(() => load(true))}}, "Always for this sender") : null,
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
                      h("button", {class: "a-name btn ghost", style: {height: "24px", padding: "0", "font-size": "inherit", "font-weight": "500"}, on: {click: () => void invoke("mail:attachment", accountId, folder, id, a.index).catch(fail)}}, a.name),
                      h("span", {class: "a-size"}, formatBytes(a.size)),
                      iconButton("download", "Save", () => void invoke("mail:save-attachment", accountId, folder, id, a.index).catch(fail)),
                  ),
              ),
          )
        : null;
    page.replaceChildren(
        bar,
        h(
            "div",
            {class: "reader-scroll"},
            h(
                "div",
                {class: "reader-head"},
                h("h1", {class: "reader-subject"}, d.subject || "(no subject)"),
                h(
                    "div",
                    {class: "reader-meta"},
                    h("span", {class: "k"}, "From"),
                    h("span", {class: "v from"}, sender ? h("span", null, h("span", {class: "from-name"}, sender.name || sender.address), sender.name ? h("span", {class: "addr"}, ` <${sender.address}>`) : null) : "(unknown sender)"),
                    h("span", {class: "date"}, fullDate(d.date)),
                    ...addrs("To", d.to),
                    ...addrs("Cc", d.cc),
                    ...addrs("Bcc", d.bcc),
                    ...addrs("Reply to", d.replyTo),
                ),
            ),
            banner,
            attachments,
            h("iframe", {class: "body-frame", title: "Message body", sandbox: "allow-popups allow-popups-to-escape-sandbox", referrerpolicy: "no-referrer", src: d.bodyUrl}),
        ),
    );
};

const load = async (images: boolean): Promise<void> => {
    try {
        detail = await invoke<MessageDetail>("mail:open", accountId, folder, id, images);
        render(detail);
        if (detail.unread) void invoke("mail:mark", accountId, folder, [id], false).catch(() => undefined);
    } catch (e) {
        page.replaceChildren(h("div", {class: "reader-empty"}, h("div", null, h("div", null, errorText(e)), h("button", {class: "btn", style: {"margin-top": "12px"}, on: {click: () => void load(images)}}, "Try again"))));
    }
};

const b = bridge();
let lastTheme = "";
b.on("shell:theme", (p) => {
    const t = p as ShellTheme;
    applyThemeVars(t);
    // Bodies are rendered to match the theme: reload when it really changed.
    const key = JSON.stringify(t.vars);
    if (lastTheme && key !== lastTheme && detail) void load(detail.imagesShown);
    lastTheme = key;
});
b.on("shell:toast", (p) => toast(p as ShellToast));

document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("input, textarea")) return;
    if (e.key === "r") compose("reply");
    else if (e.key === "a") compose("reply-all");
    else if (e.key === "f") compose("forward");
});

showLinkHints(() => page);
page.append(h("div", {class: "reader-loading"}, "Loading message…"));
void load(false);
