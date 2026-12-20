/**
 * Right-click menu for text, links and pictures, and the spell checker's languages.
 *
 * Lists and accounts draw their own menu in the page and cancel the event, so
 * this one only appears where there is something to copy, paste or correct.
 */

import {app, BrowserWindow, clipboard, Menu, type MenuItemConstructorOptions, type Session, type WebContents} from "electron";

import {SPELL_LANGUAGES, type Prefs} from "../shared/prefs.js";

/** Switch checking on or off and choose the dictionaries. Missing ones are downloaded once by the engine. */
export const applySpelling = (s: Session, {spellcheck, spellLanguages}: Prefs["privacy"]): void => {
    if (spellcheck && process.platform !== "darwin") {
        const codes = SPELL_LANGUAGES.filter((l) => spellLanguages.includes(l.id)).flatMap((l) => l.codes);
        s.setSpellCheckerLanguages(codes.filter((c) => s.availableSpellCheckerLanguages.includes(c)));
    }
    s.setSpellCheckerEnabled(spellcheck);
};

export interface TextMenuDeps {
    privacy: () => Prefs["privacy"];
    setPrivacy: (patch: Partial<Prefs["privacy"]>) => void;
    openLink: (url: string) => void;
}

type Item = MenuItemConstructorOptions;

const mailAddress = (url: string): string => {
    const raw = url.slice("mailto:".length).split("?")[0] ?? "";
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
};

/** Exported for tests. */
export const textMenu = (contents: WebContents, p: Electron.ContextMenuParams, deps: TextMenuDeps): Item[] => {
    const groups: Item[][] = [];
    // Shown next to the label only; the page already handles the keys itself.
    const key = (accelerator: string) => ({accelerator, registerAccelerator: false});
    const password = p.formControlType === "input-password";

    if (p.misspelledWord) {
        groups.push([
            ...(p.dictionarySuggestions.length
                ? p.dictionarySuggestions.slice(0, 6).map((word): Item => ({label: word, click: () => contents.replaceMisspelling(word)}))
                : [{label: "No suggestions", enabled: false}]),
            {label: "Add to dictionary", click: () => void contents.session.addWordToSpellCheckerDictionary(p.misspelledWord)},
        ]);
    }
    if (/^(https?|mailto):/i.test(p.linkURL)) {
        const mail = /^mailto:/i.test(p.linkURL);
        groups.push([
            {label: mail ? "Write to this address" : "Open link", click: () => deps.openLink(p.linkURL)},
            {label: mail ? "Copy address" : "Copy link", click: () => void clipboard.writeText(mail ? mailAddress(p.linkURL) : p.linkURL)},
        ]);
    }
    if (p.mediaType === "image" && p.hasImageContents) groups.push([{label: "Copy picture", click: () => contents.copyImageAt(p.x, p.y)}]);
    if (p.isEditable) {
        groups.push([
            {label: "Cut", ...key("CmdOrCtrl+X"), enabled: p.editFlags.canCut && !!p.selectionText, click: () => contents.cut()},
            {label: "Copy", ...key("CmdOrCtrl+C"), enabled: p.editFlags.canCopy && !!p.selectionText, click: () => contents.copy()},
            {label: "Paste", ...key("CmdOrCtrl+V"), enabled: p.editFlags.canPaste, click: () => contents.paste()},
            ...(p.editFlags.canEditRichly ? [{label: "Paste without formatting", ...key("CmdOrCtrl+Shift+V"), enabled: p.editFlags.canPaste, click: () => contents.pasteAndMatchStyle()}] : []),
            {label: "Select all", ...key("CmdOrCtrl+A"), click: () => contents.selectAll()},
        ]);
        if (!password) {
            const {spellcheck, spellLanguages} = deps.privacy();
            groups.push([
                {
                    label: "Spelling",
                    submenu: [
                        {label: "Check spelling", type: "checkbox", checked: spellcheck, click: () => deps.setPrivacy({spellcheck: !spellcheck})},
                        {type: "separator"},
                        ...SPELL_LANGUAGES.map((l): Item => {
                            const on = spellLanguages.includes(l.id);
                            return {
                                label: l.label,
                                type: "checkbox",
                                checked: on,
                                enabled: spellcheck && l.id !== "en",
                                click: () => deps.setPrivacy({spellLanguages: on ? spellLanguages.filter((x) => x !== l.id) : [...spellLanguages, l.id]}),
                            };
                        }),
                    ],
                },
            ]);
        }
    } else if (p.selectionText.trim() || p.frameURL.startsWith("cstation://mail/")) {
        groups.push([
            {label: "Copy", ...key("CmdOrCtrl+C"), enabled: !!p.selectionText.trim(), click: () => contents.copy()},
            {label: "Select all", ...key("CmdOrCtrl+A"), click: () => contents.selectAll()},
        ]);
    }
    return groups.flatMap((g, i) => (i ? [{type: "separator"} as Item, ...g] : g));
};

export const installTextMenus = (deps: TextMenuDeps): void => {
    app.on("web-contents-created", (_event, contents) => {
        contents.on("context-menu", (_e, params) => {
            const items = textMenu(contents, params, deps);
            const window = BrowserWindow.fromWebContents(contents) ?? BrowserWindow.getFocusedWindow() ?? undefined;
            if (items.length) Menu.buildFromTemplate(items).popup({...(window ? {window} : {}), ...(params.frame ? {frame: params.frame} : {})});
        });
    });
};
