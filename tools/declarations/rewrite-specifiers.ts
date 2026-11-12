import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";

import { parseSync } from "oxc-parser";

type Alias = { prefix: string; targetDir: string };

type StringLiteral = {
	type: "Literal";
	value: string;
	start: number;
	end: number;
};

const packageDir = process.cwd();
const distDir = join(packageDir, "dist");
const srcDir = join(packageDir, "src");

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const isStringLiteral = (value: unknown): value is StringLiteral =>
	isRecord(value) &&
	value.type === "Literal" &&
	typeof value.value === "string";

const readAliases = (): Alias[] => {
	const config = Bun.JSONC.parse(
		readFileSync(join(packageDir, "tsconfig.build.json"), "utf8"),
	);
	const base = Bun.JSONC.parse(
		readFileSync(join(packageDir, "tsconfig.json"), "utf8"),
	);
	const paths: unknown =
		(isRecord(config) && isRecord(config.compilerOptions)
			? config.compilerOptions.paths
			: undefined) ??
		(isRecord(base) && isRecord(base.compilerOptions)
			? base.compilerOptions.paths
			: undefined);
	if (!isRecord(paths)) return [];
	return Object.entries(paths).flatMap(([pattern, targets]) => {
		const target = Array.isArray(targets) ? targets[0] : undefined;
		if (
			!pattern.endsWith("/*") ||
			typeof target !== "string" ||
			!target.endsWith("/*")
		) {
			return [];
		}
		return [
			{
				prefix: pattern.slice(0, -1),
				targetDir: resolve(packageDir, target.slice(0, -1)),
			},
		];
	});
};

const aliases = readAliases().sort((a, b) => b.prefix.length - a.prefix.length);

const collectLiterals = (node: unknown, found: StringLiteral[]): void => {
	if (Array.isArray(node)) {
		for (const item of node) collectLiterals(item, found);
		return;
	}
	if (!isRecord(node)) return;
	switch (node.type) {
		case "ImportDeclaration":
		case "ExportAllDeclaration":
		case "ExportNamedDeclaration":
		case "ImportExpression":
		case "TSImportType":
			if (isStringLiteral(node.source)) found.push(node.source);
			break;
		case "TSExternalModuleReference":
			if (isStringLiteral(node.expression)) found.push(node.expression);
			break;
	}
	for (const value of Object.values(node)) collectLiterals(value, found);
};

const toPosix = (path: string): string => path.split(sep).join(posix.sep);

const publishedSpecifier = (file: string, specifier: string): string | null => {
	let absolute: string;
	const alias = aliases.find(({ prefix }) => specifier.startsWith(prefix));
	if (alias) {
		const inSource = resolve(
			alias.targetDir,
			specifier.slice(alias.prefix.length),
		);
		const fromSource = relative(srcDir, inSource);
		if (fromSource.startsWith("..")) {
			throw new Error(
				`${relative(packageDir, file)}: "${specifier}" points outside src and cannot be published`,
			);
		}
		absolute = join(distDir, fromSource);
	} else if (specifier.startsWith(".")) {
		absolute = resolve(dirname(file), specifier);
	} else {
		return null;
	}

	let target: string;
	if (existsSync(`${absolute}.d.ts`)) target = absolute;
	else if (existsSync(join(absolute, "index.d.ts")))
		target = join(absolute, "index");
	else if (
		/\.(js|json|css|vue)$/.test(absolute) &&
		existsSync(`${absolute.replace(/\.js$/, "")}.d.ts`)
	) {
		target = absolute.replace(/\.js$/, "");
	} else if (/\.(json|css|vue)$/.test(absolute) && existsSync(absolute)) {
		return alias ? toRelative(file, absolute) : null;
	} else {
		throw new Error(
			`${relative(packageDir, file)}: "${specifier}" resolves to no declaration file`,
		);
	}
	return `${toRelative(file, target)}.js`;
};

const toRelative = (file: string, target: string): string => {
	const path = toPosix(relative(dirname(file), target));
	return path.startsWith(".") ? path : `./${path}`;
};

const declarationFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return declarationFiles(path);
		return entry.name.endsWith(".d.ts") ? [path] : [];
	});

for (const file of declarationFiles(distDir)) {
	const source = readFileSync(file, "utf8");
	const parsed = parseSync(file, source, { lang: "ts" });
	if (parsed.errors.length > 0) {
		throw new Error(
			`${relative(packageDir, file)}: ${parsed.errors[0]?.message}`,
		);
	}
	const literals: StringLiteral[] = [];
	collectLiterals(parsed.program, literals);

	let output = "";
	let cursor = 0;
	for (const literal of literals.sort((a, b) => a.start - b.start)) {
		const next = publishedSpecifier(file, literal.value);
		if (next === null || next === literal.value) continue;
		const quote = source[literal.start] ?? '"';
		output += source.slice(cursor, literal.start) + quote + next + quote;
		cursor = literal.end;
	}
	if (cursor === 0) continue;
	writeFileSync(file, output + source.slice(cursor));
}
