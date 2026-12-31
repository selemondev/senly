import type { UsageAlertResponse, UsageAlertThreshold } from "@/core/schemas";

export function effectiveThresholds({
	thresholds,
	stop_at_limit,
}: Pick<
	UsageAlertResponse,
	"thresholds" | "stop_at_limit"
>): readonly UsageAlertThreshold[] {
	if (
		!stop_at_limit ||
		thresholds.some((level) => level.type === "PERCENT" && level.value === 100)
	)
		return thresholds;
	return [...thresholds, { type: "PERCENT", value: 100 }];
}
