export type PluginId =
	| "betterAuth"
	| "github"
	| "discord"
	| "slack"
	| "cloudflare";

export const PLUGIN_ORDER: PluginId[] = [
	"betterAuth",
	"github",
	"discord",
	"slack",
	"cloudflare",
];
