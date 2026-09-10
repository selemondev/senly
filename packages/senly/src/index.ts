import * as errorsModule from "@senly/errors";
import * as schemaModule from "@senly/schema";
import * as sharedModule from "@senly/shared";
import * as webhooksModule from "@senly/webhooks";

export const errors = errorsModule;
export const schema = schemaModule;
export const shared = sharedModule;
export const webhooks = webhooksModule;

// SDK entry point and plugin-authoring toolkit. The built-in plugin
// factories live at the `@senly/core/plugins` subpath.
export { createSenly, createSenlyEndpoint } from "./init";
export { DEFAULT_VERSION } from "./utils/version";
export type { SenlyOptions } from "./types/init";
export * from "./plugins";
