import type { DatabaseId, RedisId } from "../stack";

export interface TemplateContext {
	srcDir: boolean;
	basePath: string;
	ts: boolean;
	appName: string;
	tunnel: boolean;
	dependencies: Record<string, string>;
	billing?: string;
	nuxtConfig?: string;
	database: DatabaseId;
	redis: RedisId;
}

export interface TemplateFile {
	path: string;
	content: string;
	role: "billing" | "mount" | "page";
	dependencies: string[];
	done?: (before: string) => boolean;
	patch?: (before: string) => string | null;
	patchOnly?: boolean;
	manual: string;
}

export type FrameworkTemplate = (ctx: TemplateContext) => {
	files: TemplateFile[];
	runtimeDependencies?: string[];
};
