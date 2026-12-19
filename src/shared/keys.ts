/** Show keyboard shortcuts the way each platform writes them (Ctrl → ⌘ on macOS). */
export const platformKeys = (text: string, platform: string): string =>
    platform === "darwin" ? text.replace(/\bCtrl\b/g, "⌘").replace(/\bAlt\b/g, "⌥").replace(/\bShift\b/g, "⇧") : text;

/** Rewrite every `title` attribute under `root` for the platform. */
export const localiseTitles = (root: ParentNode, platform: string): void => {
    if (platform !== "darwin") return;
    for (const el of root.querySelectorAll<HTMLElement>("[title]")) el.title = platformKeys(el.title, platform);
};
