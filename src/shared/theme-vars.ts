/** Map the active theme onto the CSS variables used by every app page. */

import type {Prefs} from "./prefs.js";
import {resolveTokens, THEMES, type ThemeId, type ThemeMode} from "./themes.js";

export interface ResolvedTheme {
    id: ThemeId;
    mode: ThemeMode;
}

export const resolveActiveTheme = (prefs: Prefs, systemPrefersDark: boolean): ResolvedTheme => {
    const choice = prefs.appearance.theme;
    const id: ThemeId = choice === "system" ? (systemPrefersDark ? prefs.appearance.darkTheme : prefs.appearance.lightTheme) : choice;
    return {id, mode: THEMES[id].mode};
};

export const shellVariables = (prefs: Prefs, theme: ResolvedTheme): Record<string, string> => {
    const t = resolveTokens(theme.id, prefs.appearance.accent);
    return {
        "--c-chrome": t.chrome,
        "--c-sidebar": t.sidebar,
        "--c-list": t.list,
        "--c-list-unread": t.listUnread,
        "--c-reader": t.reader,
        "--c-elevated": t.elevated,
        "--c-weak": t.weak,
        "--c-strong": t.strong,
        "--c-text": t.text,
        "--c-text-weak": t.textWeak,
        "--c-text-hint": t.textHint,
        "--c-text-disabled": t.textDisabled,
        "--c-border": t.border,
        "--c-border-weak": t.borderWeak,
        "--c-accent": t.accent,
        "--c-accent-text": t.accentText,
        "--c-danger": t.danger,
        "--c-warning": t.warning,
        "--c-success": t.success,
        "--c-info": t.info,
        "--c-star": t.star,
        "--c-mark-bg": t.markBg,
        "--c-mark-text": t.markText,
        "--c-shadow": t.shadow,
    };
};
