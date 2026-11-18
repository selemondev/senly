import type { EngineRequest, WorkerMessage } from "./protocol";
import { runSchema } from "./run-schema";

self.addEventListener("error", (event) => event.preventDefault());

self.addEventListener("message", (event: MessageEvent<EngineRequest>) => {
	const response: WorkerMessage = runSchema(event.data.source, event.data.id);
	self.postMessage(response);
});

const ready: WorkerMessage = { ready: true };
self.postMessage(ready);
