export const benefitDeliveryJobId = (
	pluginId: "discord" | "github" | "slack",
	benefitGrantId: string,
): string => `${pluginId}-deliver-${benefitGrantId}`;
