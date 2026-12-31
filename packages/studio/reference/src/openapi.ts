import { createOpenAPIPage } from "fumadocs-openapi/ui";

import { ReferenceCodeBlock } from "./components/code-block.tsx";
import { PlaygroundResult } from "./components/event-stream-result.tsx";
import {
	installPlaygroundFetch,
	playgroundFetchOptions,
} from "./lib/event-stream.ts";
import { usesCloudflareAccess } from "./lib/pairing.ts";

const enabled = !usesCloudflareAccess();
if (enabled) installPlaygroundFetch();

export const OpenAPIPage = createOpenAPIPage({
	storageKeyPrefix: "senly-reference-",
	shikiOptions: {
		themes: { light: "github-light", dark: "github-dark" },
	},
	components: { CodeBlock: ReferenceCodeBlock },
	playground: {
		enabled,
		fetchOptions: playgroundFetchOptions,
		components: { ResultDisplay: PlaygroundResult },
	},
});
