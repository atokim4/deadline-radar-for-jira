/** Today's date in UTC (YYYY-MM-DD): deadlines are vendor dates, read as UTC days. */
export const utcToday = (now: Date = new Date()): string => now.toISOString().slice(0, 10);
