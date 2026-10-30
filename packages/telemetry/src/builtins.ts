import type * as Fs from "node:fs";
import type * as Os from "node:os";
import type * as Path from "node:path";

import { detectRuntime } from "./environment.js";

export type NodeBuiltins = {
	fs: typeof Fs;
	os: typeof Os;
	path: typeof Path;
	cwd: () => string;
};

let loading: Promise<NodeBuiltins | null> | undefined;

async function load(): Promise<NodeBuiltins | null> {
	const proc = globalThis.process;
	if (typeof proc?.cwd !== "function") return null;
	// Loaded at call time so Worker and browser bundles of this package never evaluate them.
	try {
		const [fs, os, path] = await Promise.all([
			import(/* @vite-ignore */ /* webpackIgnore: true */ "node:fs"),
			import(/* @vite-ignore */ /* webpackIgnore: true */ "node:os"),
			import(/* @vite-ignore */ /* webpackIgnore: true */ "node:path"),
		]);
		return { fs, os, path, cwd: () => proc.cwd() };
	} catch {
		return null;
	}
}

/** Node's file system modules, or `null` on Workers and runtimes without them. Loaded once. */
export function nodeBuiltins(): Promise<NodeBuiltins | null> {
	if (detectRuntime() === "workerd") return Promise.resolve(null);
	loading ??= load();
	return loading;
}
