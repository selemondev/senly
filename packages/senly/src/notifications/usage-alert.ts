export const USAGE_ALERT_HOOK = "usageAlert";
export const UNCONFIRMED_USAGE_ALERT =
	"Usage alert delivery is unconfirmed. Check the channel before resending.";
export const REJECTED_USAGE_ALERT =
	"The channel rejected the usage alert on the last attempt.";

export function usageAlertText({
	meter,
	usage,
	limit,
	blocked,
	threshold,
	multipleThresholds,
}: {
	meter: { name: string | null };
	usage: number;
	limit: number | null;
	blocked: boolean;
	threshold: { type: "PERCENT" | "UNITS"; value: number };
	multipleThresholds?: boolean;
}): string {
	const used =
		limit === null ? `${usage} units used` : `${usage} of ${limit} units used`;
	const level =
		threshold.type === "PERCENT"
			? `${threshold.value}%`
			: `${threshold.value} units`;
	const reached = multipleThresholds ? ` reached ${level}` : "";
	return `${meter.name ?? "Metered usage"}${reached}: ${used}.${blocked ? " Further usage is blocked until the limit resets." : ""}`;
}
