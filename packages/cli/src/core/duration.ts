import { CliError, type Fix } from "./errors";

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

export const formatDuration = (ms: number): string => {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
	const total = Math.round(ms / 1000);
	const seconds = total % 60;
	return seconds === 0
		? `${Math.floor(total / 60)}m`
		: `${Math.floor(total / 60)}m ${seconds}s`;
};

export const parseTimeout = (raw: string, fix: Fix): number => {
	const ms = parseDuration(raw);
	if (ms !== null) return ms;
	throw new CliError({
		reason: "invalid_duration",
		message: `Can't use --timeout ${raw}.`,
		rows: [["Expected", DURATION_FORMS]],
		fix,
		data: { option: "timeout", value: raw },
	});
};
