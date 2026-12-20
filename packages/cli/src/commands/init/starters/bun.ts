import { BUN_TSCONFIG, json } from "./shared";
import type { FrameworkStarter } from "./types";

export const bunStarter: FrameworkStarter = ({ name }) => ({
	dirs: ["src"],
	files: [
		{
			path: "package.json",
			content: json({
				name,
				version: "0.0.0",
				private: true,
				type: "module",
				scripts: {
					dev: "bun --watch src/index.ts",
					build: "tsc --noEmit",
				},
				devDependencies: {
					"@types/bun": "^1.5.0",
					typescript: "^5.9.0",
				},
			}),
		},
		{
			path: "tsconfig.json",
			content: json(BUN_TSCONFIG),
		},
	],
});
