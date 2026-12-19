import addressparser from "nodemailer/lib/addressparser";

import type {Address} from "../shared/mail.js";

/** Parse a header value like `"Ann" <a@x.com>, b@y.org` into addresses (groups flattened). */
export const parseAddressHeader = (value: string | undefined | null): Address[] => {
    if (!value) return [];
    try {
        return addressparser(value, {flatten: true})
            .filter((a) => a.address)
            .map((a) => ({name: (a.name || "").trim(), address: a.address.trim()}));
    } catch {
        return [];
    }
};

const ENTITIES: Record<string, string> = {amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " "};

/** Decode the HTML entities Gmail uses in snippets. */
export const decodeEntities = (s: string): string =>
    s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === "#") {
            const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
    });
