import { senlyDependencyNames } from "./check-published-deps.ts";
import {
	publishablePackages,
	REPO_ROOT,
	type WorkspacePackage,
} from "./packages.ts";

export const topologicalPublishOrder = (
	packages: WorkspacePackage[],
): WorkspacePackage[] => {
	const byName = new Map<string, WorkspacePackage>();
	for (const pkg of packages) {
		const name = pkg.manifest.name;
		if (name !== undefined) byName.set(name, pkg);
	}

	const indegree = new Map<string, number>();
	const dependents = new Map<string, string[]>();
	for (const name of byName.keys()) {
		indegree.set(name, 0);
		dependents.set(name, []);
	}

	for (const [name, pkg] of byName) {
		for (const dependency of senlyDependencyNames(pkg.manifest)) {
			if (!byName.has(dependency) || dependency === name) continue;
			indegree.set(name, (indegree.get(name) ?? 0) + 1);
			dependents.get(dependency)?.push(name);
		}
	}

	const ready = [...indegree.entries()]
		.flatMap(([name, count]) => (count === 0 ? [name] : []))
		.sort();

	const ordered: WorkspacePackage[] = [];
	while (ready.length > 0) {
		const current = ready.shift();
		if (current === undefined) break;
		const pkg = byName.get(current);
		if (pkg !== undefined) ordered.push(pkg);

		for (const dependent of dependents.get(current) ?? []) {
			const remaining = (indegree.get(dependent) ?? 0) - 1;
			indegree.set(dependent, remaining);
			if (remaining === 0) {
				ready.push(dependent);
				ready.sort();
			}
		}
	}

	if (ordered.length !== byName.size) {
		const unresolved = [...indegree.entries()]
			.flatMap(([name, count]) => (count > 0 ? [name] : []))
			.sort();
		throw new Error(
			`Circular dependency between publishable packages: ${unresolved.join(", ")}`,
		);
	}

	return ordered;
};

const main = (): void => {
	const ordered = topologicalPublishOrder(publishablePackages(REPO_ROOT));
	for (const pkg of ordered) {
		console.log(`${pkg.manifest.name}\t${pkg.dir}`);
	}
};

if (import.meta.main) main();
