import type { EngineRequest, EngineResponse } from "./protocol";
import { runSchema } from "./run-schema";

self.addEventListener("message", (event: MessageEvent<EngineRequest>) => {
	const response: EngineResponse = runSchema(event.data.source, event.data.id);
	self.postMessage(response);
});
