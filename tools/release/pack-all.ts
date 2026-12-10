import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { $ } from "bun";

import { type Manifest, publishablePackages, REPO_ROOT } from "./packages.ts";
import { topologicalPublishOrder } from "./publish-order.ts";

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

const main = async (): Promise<void> => {
	const outDir = argument("--out");
	const expectedVersion = argument("--version");
	if (outDir === undefined || expectedVersion === undefined) {
		console.error("Pass --out <dir> --version <major.minor.patch>");
		process.exit(2);
	}

	mkdirSync(outDir, { recursive: true });
	const ordered = topologicalPublishOrder(publishablePackages(REPO_ROOT));
	const entries: PublishEntry[] = [];

	for (const pkg of ordered) {
		const before = new Set(
			readdirSync(outDir).filter((file) => file.endsWith(".tgz")),
		);
		const packed = await $`bun pm pack --ignore-scripts --destination ${outDir}`
			.cwd(join(REPO_ROOT, pkg.dir))
			.nothrow();
		if (packed.exitCode !== 0) {
			process.exit(packed.exitCode);
		}
		const added = readdirSync(outDir).filter(
			(file) => file.endsWith(".tgz") && !before.has(file),
		);
		const file = added[0];
		if (file === undefined) {
			throw new Error(
				`No tarball produced for ${pkg.manifest.name ?? pkg.dir}`,
			);
		}
		const fullPath = join(outDir, file);
		const raw = await $`tar -xOzf ${fullPath} package/package.json`.text();
		// SAFETY: package/package.json inside a packed tarball is a valid npm manifest object.
		const manifest = JSON.parse(raw) as Manifest;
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
			name: manifest.name ?? pkg.dir,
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
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
