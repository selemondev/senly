/**
 * Values are bound locally and exported as declarations, not `export ... from`:
 * bun's bundler collapses re-export-only entry files into stubs whose exports
 * don't exist.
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
