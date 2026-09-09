/**
 * Built-in plugin factories. Import and pass via
 * `createSenly({ plugins: [discord({...}), ...] })`.
 *
 * Every plugin closes over its own credentials from the factory options
 * (never process env, except the env-driven cloudflare tunnel), so a single
 * Senly instance can host several isolated third-party apps.
 */
export { betterAuth } from "./better-auth";
export type {
	BetterAuthLike,
	BetterAuthPluginOptions,
	BetterAuthSession,
	BetterAuthUser,
	CustomerAuthLink,
} from "./better-auth/types";
export { discord } from "./discord";
export type { DiscordPluginOptions } from "./discord/types";
export { github } from "./github";
export type { GithubPluginOptions } from "./github/types";
export { slack } from "./slack";
export type { SlackPluginOptions } from "./slack/types";
export type { CloudflarePluginOptions } from "./tunnel";
export { cloudflare } from "./tunnel";
