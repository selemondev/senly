import * as errorsModule from "@senly/errors";
import * as schemaModule from "@senly/schema";
import * as sharedModule from "@senly/shared";
import * as webhooksModule from "@senly/webhooks";

export const errors = errorsModule;
export const schema = schemaModule;
export const shared = sharedModule;
export const webhooks = webhooksModule;

// SDK entry point and plugin-authoring toolkit.
export { createSenly, createSenlyEndpoint } from "./init";
export * from "./plugins";
/**
 * Built-in plugins. Import and pass via `createSenly({ plugins: [...] })`.
 */
export { betterAuth as betterAuthPlugin } from "./plugins/better-auth";
export { discord as discordPlugin } from "./plugins/discord";
export { github as githubPlugin } from "./plugins/github";
export { slack as slackPlugin } from "./plugins/slack";
export { tunnelPlugin } from "./plugins/tunnel";
