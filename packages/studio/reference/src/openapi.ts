import { createOpenAPIPage } from "fumadocs-openapi/ui";

import { ReferenceCodeBlock } from "./components/code-block.tsx";
import { PlaygroundResult } from "./components/event-stream-result.tsx";
import {
	installPlaygroundFetch,
	playgroundFetchOptions,
} from "./lib/event-stream.ts";

installPlaygroundFetch();

// Client-side factory only: the server `createOpenAPI()` reads files and must stay out of this bundle.
// The storage prefix avoids clashing with the dashboard's localStorage on the same origin.
export const OpenAPIPage = createOpenAPIPage({
	storageKeyPrefix: "senly-reference-",
	shikiOptions: {
		themes: { light: "github-light", dark: "github-dark" },
	},
	components: { CodeBlock: ReferenceCodeBlock },
	playground: {
		fetchOptions: playgroundFetchOptions,
		components: { ResultDisplay: PlaygroundResult },
	},
});
