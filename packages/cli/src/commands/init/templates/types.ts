import type { DatabaseId, RedisId } from "../stack";

export interface TemplateContext {
	/** The project keeps its code under `src/`. */
	srcDir: boolean;
	basePath: string;
	ts: boolean;
	appName: string;
	/** Adds the dev tunnel plugin to a new billing file. */
	tunnel: boolean;
	/** package.json dependencies and devDependencies, for frameworks whose code differs by version or variant. */
	dependencies: Record<string, string>;
	/** Where the billing file is (or goes) instead of the template's default path. */
	billing?: string;
	database: DatabaseId;
	redis: RedisId;
}

export interface TemplateFile {
	path: string;
	content: string;
	role: "billing" | "mount";
	/** Packages the file imports beyond @senly/core and @senly/schema. */
	dependencies: string[];
	/** An existing file at `path` already does this file's job. Defaults to "it calls billing.handler". */
	done?: (before: string) => boolean;
	/** Adds billing to an existing file at `path`; null when the file has no shape it can safely edit. */
	patch?: (before: string) => string | null;
	/** What to add by hand when the file exists and can't be patched. */
	manual: string;
}

export type FrameworkTemplate = (ctx: TemplateContext) => {
	files: TemplateFile[];
};
