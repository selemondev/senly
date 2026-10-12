/**
 * The dedupe id for a plugin's benefit delivery job. BullMQ rejects custom ids with a colon (it
 * reserves `a:b:c` for repeatable jobs), so the parts are joined with dashes.
 */
export const benefitDeliveryJobId = (
	pluginId: "discord" | "github" | "slack",
	benefitGrantId: string,
): string => `${pluginId}-deliver-${benefitGrantId}`;
