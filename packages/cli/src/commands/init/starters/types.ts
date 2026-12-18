import type { FrameworkId, PackageManager } from "../../../core/project";

export type ScaffoldFramework = Exclude<FrameworkId, "remix">;

export interface StarterContext {
	name: string;
	appName: string;
	packageManager: PackageManager;
}

export interface StarterFile {
	path: string;
	content: string;
}

export interface StarterApp {
	files: StarterFile[];
	dirs?: string[];
}

export type FrameworkStarter = (ctx: StarterContext) => StarterApp;
