export const BUILTIN_USAGE_ALERT_CHANNELS = ["email", "sms"] as const;
export type BuiltinUsageAlertChannel =
	(typeof BUILTIN_USAGE_ALERT_CHANNELS)[number];
export const MAX_DELIVERY_PLUGIN_ID_LENGTH = 255;
export const isPluginId = (id: string) => /^[a-z0-9@/._:-]+$/.test(id);
