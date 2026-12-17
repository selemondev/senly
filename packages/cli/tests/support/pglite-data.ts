import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll } from "vitest";

export const pgliteDataDirs = (): (() => Promise<string>) => {
	let template = "";
	beforeAll(async () => {
		template = await mkdtemp(join(tmpdir(), "senly-pglite-template-"));
		await (await PGlite.create(template)).close();
	}, 60_000);
	afterAll(async () => {
		if (template) await rm(template, { recursive: true, force: true });
	});
	return async () => {
		const data = await mkdtemp(join(tmpdir(), "senly-pglite-"));
		await cp(template, data, { recursive: true });
		return data;
	};
};
