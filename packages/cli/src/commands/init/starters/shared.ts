export type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

export const json = (value: JsonValue): string =>
	`${JSON.stringify(value, null, 2)}\n`;

export const appTitle = (name: string): string => {
	const words = (name.split("/").at(-1) ?? name)
		.split(/[-_.\s]+/)
		.filter(Boolean);
	return words.length === 0
		? "My App"
		: words.map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
};

export const NODE_TSCONFIG = {
	compilerOptions: {
		target: "ES2022",
		module: "ESNext",
		moduleResolution: "Bundler",
		strict: true,
		skipLibCheck: true,
		noEmit: true,
		types: ["node"],
	},
	include: ["src"],
};

export const BUN_TSCONFIG = {
	compilerOptions: {
		target: "ESNext",
		module: "Preserve",
		moduleResolution: "Bundler",
		allowImportingTsExtensions: true,
		verbatimModuleSyntax: true,
		strict: true,
		skipLibCheck: true,
		noEmit: true,
	},
	include: ["src"],
};

export const NODE_DEV_DEPENDENCIES = {
	"@types/node": "^26.0.0",
	tsx: "^4.20.0",
	typescript: "^5.9.0",
};

export const TSX_DEV = "tsx watch --env-file=.env src/index.ts";
