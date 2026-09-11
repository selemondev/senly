import { createOpenAPIPage } from "fumadocs-openapi/ui";

/**
 * The single `<OpenAPIPage />` instance for this app.
 *
 * `createOpenAPIPage` is the client-side factory: it accepts an already
 * bundled document through `payload.bundled`, which is exactly what the
 * connector hands us at runtime. `createOpenAPI()` from
 * `fumadocs-openapi/server` is the server-only counterpart (it reads files and
 * spawns watchers) and must never be imported here — nothing in this bundle
 * may reach for the filesystem.
 *
 * `storageKeyPrefix` is namespaced because the connector serves the dashboard
 * from the same origin, and Fumadocs keeps playground state in `localStorage`.
 */
export const OpenAPIPage = createOpenAPIPage({
	storageKeyPrefix: "senly-reference-",
	shikiOptions: {
		themes: { light: "github-light", dark: "github-dark" },
	},
});
