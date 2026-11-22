import { OFFICIAL_PACKAGES } from "../../packages/cli/src/core/official-packages.ts";
import {
	isSenlyPackage,
	publishablePackages,
	REPO_ROOT,
	type WorkspacePackage,
	workspacePackages,
} from "./packages.ts";

export const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];

export const REPOSITORY_URL = "git+https://github.com/selemondev/senly.git";

export const installScriptProblems = (pkg: WorkspacePackage): string[] =>
	INSTALL_SCRIPTS.flatMap((script) =>
		pkg.manifest.scripts?.[script] === undefined
			? []
			: [
					`defines the "${script}" script; @senly packages never run code at install time`,
				],
	);

export const repositoryProblems = ({
	dir,
	manifest,
}: WorkspacePackage): string[] => {
	const repository = manifest.repository;
	if (repository?.url !== REPOSITORY_URL) {
		return [
			`needs "repository": { "type": "git", "url": "${REPOSITORY_URL}", "directory": "${dir}" } for npm provenance`,
		];
	}
	if (repository.directory !== dir) {
		return [
			`"repository.directory" is "${repository.directory}"; expected "${dir}"`,
		];
	}
	return [];
};

export const filesProblems = ({ manifest }: WorkspacePackage): string[] =>
	manifest.files !== undefined && manifest.files.length > 0
		? []
		: [`needs a "files" list so the tarball holds only the files named there`];

const OFFICIAL_LIST = "packages/cli/src/core/official-packages.ts";

export const officialListProblems = (
	publishable: string[],
	official: string[],
): string[] => [
	...publishable.flatMap((name) =>
		official.includes(name)
			? []
			: [`${name} is public but missing from ${OFFICIAL_LIST}`],
	),
	...official.flatMap((name) =>
		publishable.includes(name)
			? []
			: [`${name} is in ${OFFICIAL_LIST} but no public package has that name`],
	),
];

const main = (): void => {
	const publishable = new Set(
		publishablePackages(REPO_ROOT).map((pkg) => pkg.dir),
	);
	let failed = 0;
	for (const pkg of workspacePackages(REPO_ROOT).filter(isSenlyPackage)) {
		const problems = [
			...installScriptProblems(pkg),
			...(publishable.has(pkg.dir)
				? [...repositoryProblems(pkg), ...filesProblems(pkg)]
				: []),
		];
		const label = `${pkg.manifest.name} (${pkg.dir})`;
		if (problems.length === 0) {
			console.log(`pass  ${label}`);
			continue;
		}
		failed += 1;
		console.log(`FAIL  ${label}`);
		for (const problem of problems) console.log(`      ${problem}`);
	}
	const listProblems = officialListProblems(
		publishablePackages(REPO_ROOT).flatMap(
			({ manifest }) => manifest.name ?? [],
		),
		OFFICIAL_PACKAGES,
	);
	for (const problem of listProblems) console.log(`FAIL  ${problem}`);
	if (failed > 0 || listProblems.length > 0) {
		console.error(
			`\n${failed} package manifests and ${listProblems.length} official list entries failed.`,
		);
		process.exit(1);
	}
};

if (import.meta.main) main();
