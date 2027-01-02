const DELAY_SECONDS = /^\d+$/;
const HTTP_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*, /;
const ASCTIME_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} /;

export const parseRetryAfter = (
	header: string | null,
	now: Date,
	maxRetryAfterSeconds = 86_400,
): number | null => {
	if (header === null) return null;
	const value = header.trim();
	if (value === "") return null;
	const capMs = maxRetryAfterSeconds * 1000;
	if (DELAY_SECONDS.test(value)) return Math.min(Number(value) * 1000, capMs);
	if (!HTTP_DATE.test(value) && !ASCTIME_DATE.test(value)) return null;
	const at = Date.parse(value);
	if (Number.isNaN(at)) return null;
	return Math.min(Math.max(at - now.getTime(), 0), capMs);
};
