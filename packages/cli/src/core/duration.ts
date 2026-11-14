const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

const DURATION = /^([1-9]\d*)(ms|s|m|h)$/;

export const DURATION_FORMS = "a duration above 0 such as 500ms, 30s, 2m or 1h";

export const parseDuration = (raw: string): number | null => {
	const match = DURATION.exec(raw);
	const unit = match?.[2];
	if (
		match === null ||
		(unit !== "ms" && unit !== "s" && unit !== "m" && unit !== "h")
	)
		return null;
	return Number(match[1]) * UNIT_MS[unit];
};
