import { betterAuth } from "./better-auth";
import { discord } from "./discord";
import { github } from "./github";
import { slack } from "./slack";
import { checkTunnelPermission, cloudflare } from "./tunnel";

export type {
	BetterAuthLike,
	BetterAuthPluginOptions,
	BetterAuthSession,
	BetterAuthUser,
	CustomerAuthLink,
} from "./better-auth/types";
export type { DiscordPluginOptions } from "./discord/types";
export type { GithubPluginOptions } from "./github/types";
export type { SlackPluginOptions } from "./slack/types";
export type { CloudflarePluginOptions, TunnelPermissionCheck } from "./tunnel";
export {
	betterAuth,
	checkTunnelPermission,
	cloudflare,
	discord,
	github,
	slack,
};
