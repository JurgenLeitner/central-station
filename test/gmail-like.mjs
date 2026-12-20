// Teaches the local test IMAP server Gmail's "category:" search, which it does not know.
// A test message belongs to a section through an "X-Test-Section: promotions" header.
export const withSections = (server) => {
    const handler = (_connection, message, _sequence, raw) => {
        const m = /^category:(\w+)$/.exec(String(raw));
        if (!m) throw new Error(`unexpected X-GM-RAW search: ${raw}`);
        return new RegExp(`^X-Test-Section: ${m[1]}\\r?$`, "m").test(message.raw.toString());
    };
    handler.argumentTypes = () => ["string"];
    server.searchHandlers["X-GM-RAW"] = handler;
    return server;
};
