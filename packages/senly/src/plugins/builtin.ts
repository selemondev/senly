/**
 * Built-in plugin factories. Import and pass via
 * `createSenly({ plugins: [discord({...}), ...] })`.
 *
 * Every plugin closes over its own credentials from the factory options
 * (never process env, except the env-driven cloudflare tunnel), so a single
 * Senly instance can host several isolated third-party apps.
 *
 * Values are bound locally and exported as declarations (not `export ... from`
 * re-exports): bun's bundler collapses re-export-only entry files into bare
 * stubs that reference nothing, producing a module whose exports don't exist.
 */
import { betterAuth } from "./better-auth";
import { discord } from "./discord";
import { github } from "./github";
import { slack } from "./slack";
import { cloudflare } from "./tunnel";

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
export type { CloudflarePluginOptions } from "./tunnel";
export { betterAuth, cloudflare, discord, github, slack };
