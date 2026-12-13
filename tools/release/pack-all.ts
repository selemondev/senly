import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { packWorkspaces } from "./pack-workspaces.ts";
import type { Manifest } from "./packages.ts";

export interface PublishEntry {
	name: string;
	version: string;
	file: string;
}

const argument = (name: string): string | undefined => {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
};

const workspaceSpecifierProblems = (manifest: Manifest): string[] => {
	const sections = [
		manifest.dependencies ?? {},
		manifest.peerDependencies ?? {},
	];
	const problems: string[] = [];
	for (const section of sections) {
		for (const [dep, range] of Object.entries(section)) {
			if (range.startsWith("workspace:")) {
				problems.push(
					`${manifest.name ?? "package"} still has unresolved "${dep}": "${range}"`,
				);
			}
		}
	}
	return problems;
};

const main = (): void => {
	const outDir = argument("--out");
	const expectedVersion = argument("--version");
	if (outDir === undefined || expectedVersion === undefined) {
		console.error("Pass --out <dir> --version <major.minor.patch>");
		process.exit(2);
	}

	const entries: PublishEntry[] = [];

	for (const { file, manifest } of packWorkspaces(outDir)) {
		if (manifest.version !== expectedVersion) {
			throw new Error(
				`Packed ${manifest.name ?? file} has version ${manifest.version ?? "missing"}; expected ${expectedVersion}`,
			);
		}
		const problems = workspaceSpecifierProblems(manifest);
		if (problems.length > 0) {
			throw new Error(problems.join("\n"));
		}
		entries.push({
			name: manifest.name!,
			version: expectedVersion,
			file,
		});
		console.log(`pack  ${manifest.name}@${expectedVersion} -> ${file}`);
	}

	writeFileSync(
		join(outDir, "publish-order.json"),
		`${JSON.stringify(entries, null, 2)}\n`,
	);
	console.log(
		`Packed ${entries.length} packages in topological publish order.`,
	);
};

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
