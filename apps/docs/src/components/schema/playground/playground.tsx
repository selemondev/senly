import { highlightSource } from "./code-theme";
import { PlaygroundClient } from "./playground-client";
import { renderOutput } from "./render-output";
import { runSchema } from "./run-schema";
import { STARTER_SOURCE } from "./starter";

/** The live schema playground, rendered first with the starter schema's real output. */
export async function SchemaPlayground() {
	const result = runSchema(STARTER_SOURCE);
	if (!result.ok)
		throw new Error(
			`The starter schema fails (${result.error.kind}): ${result.error.message}`,
		);
	return (
		<PlaygroundClient
			sourceHtml={highlightSource(STARTER_SOURCE)}
			snapshot={await renderOutput(result)}
		/>
	);
}
