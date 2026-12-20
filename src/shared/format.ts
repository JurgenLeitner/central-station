export const formatSize = (n: number): string => {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** List date: time today, "Yesterday 19 Dec", "Thu 17 Dec" within a week, else "12 Dec" / "12 Dec 2025". */
export const listDate = (ms: number, dateOnly: boolean, now = new Date()): string => {
    if (!ms) return "";
    const d = new Date(ms);
    if (sameDay(d, now)) return d.toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit"});
    const ago = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    const thisYear = d.getFullYear() === now.getFullYear();
    const recent = d < now && d >= ago(6);
    const date = d.toLocaleDateString("en-GB", thisYear || recent ? {day: "numeric", month: "short"} : {day: "numeric", month: "short", year: "numeric"});
    if (dateOnly || !recent) return date;
    return `${sameDay(d, ago(1)) ? "Yesterday" : d.toLocaleDateString("en-GB", {weekday: "short"})} ${date}`;
};
