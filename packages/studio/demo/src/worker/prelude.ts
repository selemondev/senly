import { Buffer } from "node:buffer";

type DemoProcess = { env: Record<string, string | undefined> };

type DemoGlobal = Omit<typeof globalThis, "global" | "Buffer" | "process"> & {
	global?: typeof globalThis;
	Buffer?: typeof Buffer;
	process?: DemoProcess;
};

// SAFETY: Browser worker globalThis may hold or receive global, Buffer, and process shims.
const demoGlobal = globalThis as DemoGlobal;

if (demoGlobal.global === undefined) {
	demoGlobal.global = globalThis;
}
if (demoGlobal.Buffer === undefined) {
	demoGlobal.Buffer = Buffer;
}
let processRef = demoGlobal.process;
if (!(processRef instanceof Object) || !("env" in processRef)) {
	processRef = { env: {} };
	demoGlobal.process = processRef;
}
const { env } = processRef;
env.SENLY_STUDIO = "1";
env.NODE_ENV = "development";
env.SENLY_SECRET = "senly-studio-docs-demo-secret-not-used-for-anything";
