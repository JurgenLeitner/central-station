import path from "node:path";

import type {WebService} from "../shared/mail.js";

export const APP_NAME = "Central Station";
/** Windows AppUserModelID / Linux desktop identity. Must match electron-builder `appId`. */
export const APP_ID = "app.centralstation.mail";

export const REPO = "JurgenLeitner/central-station";
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

/** In-memory partition for attachment viewer windows. */
export const PREVIEW_PARTITION = "cs-preview";
/** In-memory partition for API calls (Gmail API, OAuth, remote images): no cookies, no cache. */
export const API_PARTITION = "cs-api";
/** Persistent partition prefix for embedded web accounts (one per account). */
export const WEB_PARTITION_PREFIX = "persist:web-";

export const UI_SCHEME = "cstation";
export const UI_ORIGIN = `${UI_SCHEME}://app`;
export const UI_ENTRY = `${UI_ORIGIN}/renderer/index.html`;
export const COMPOSE_ENTRY = `${UI_ORIGIN}/renderer/compose.html`;
export const MESSAGE_ENTRY = `${UI_ORIGIN}/renderer/message.html`;
export const MAIL_ORIGIN = `${UI_SCHEME}://mail`;

export const TITLE_BAR_HEIGHT = 40;

/** Mail websites shown inside the app: where each starts and the only domains it may use. */
export const WEB_SERVICES: Record<WebService, {url: string; domains: string[]}> = {
    tuta: {url: "https://app.tuta.com/", domains: ["tuta.com", "tutanota.com", "tutanota.de", "tuta.io", "keemail.me", "tutamail.com"]},
    // yimg.com and oath.com serve Yahoo's own scripts, styles and consent page.
    yahoo: {url: "https://mail.yahoo.com/", domains: ["yahoo.com", "yahoo.net", "yimg.com", "yahooapis.com", "oath.com"]},
};
export const isServiceHost = (service: WebService, host: string): boolean => WEB_SERVICES[service].domains.some((d) => host === d || host.endsWith(`.${d}`));
export const serviceOfHost = (host: string): WebService | null => (Object.keys(WEB_SERVICES) as WebService[]).find((s) => isServiceHost(s, host)) ?? null;

/** Google Cloud console pages linked from the setup guide. */
export const GOOGLE_CONSOLE_URL = "https://console.cloud.google.com/apis/credentials";

/** dist/ui (served via cstation://). __dirname is dist/main at runtime. */
export const UI_ROOT = path.join(__dirname, "..", "ui");
export const RESOURCES_ROOT = path.join(__dirname, "..", "..", "resources");
