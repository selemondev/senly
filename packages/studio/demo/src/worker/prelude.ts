import { Buffer } from "node:buffer";

type NodeGlobals = {
	global?: typeof globalThis;
	Buffer?: typeof Buffer;
	process?: { env: Record<string, string | undefined> };
};

const scope = globalThis as unknown as NodeGlobals;
scope.global ??= globalThis;
scope.Buffer ??= Buffer;
scope.process ??= { env: {} };
scope.process.env.SENLY_STUDIO = "1";
scope.process.env.NODE_ENV = "development";
scope.process.env.SENLY_WEBHOOK_SECRET =
	"senly-studio-docs-demo-secret-not-used-for-anything";
