// Core and its dependencies read these Node globals at import time, so they must exist before core loads.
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
// Studio mode: core skips its workers and schedulers, as under the real `senly studio` CLI.
scope.process.env.SENLY_STUDIO = "1";
