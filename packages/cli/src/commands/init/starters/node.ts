import { json, NODE_DEV_DEPENDENCIES, NODE_TSCONFIG, TSX_DEV } from "./shared";
import type { FrameworkStarter } from "./types";

export const nodeStarter: FrameworkStarter = ({ name }) => ({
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
					dev: TSX_DEV,
					build: "tsc --noEmit",
				},
				devDependencies: NODE_DEV_DEPENDENCIES,
			}),
		},
		{
			path: "tsconfig.json",
			content: json(NODE_TSCONFIG),
		},
	],
});
