import { createOpenAPIPage } from "fumadocs-openapi/ui";

// Client-side factory only: the server `createOpenAPI()` reads files and must stay out of this bundle.
// The storage prefix avoids clashing with the dashboard's localStorage on the same origin.
export const OpenAPIPage = createOpenAPIPage({
	storageKeyPrefix: "senly-reference-",
	shikiOptions: {
		themes: { light: "github-light", dark: "github-dark" },
	},
});
