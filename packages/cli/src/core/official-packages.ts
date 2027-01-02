export const OFFICIAL_PACKAGES = [
	"@senly/cli",
	"@senly/core",
	"@senly/email",
	"@senly/ingestion",
	"@senly/logger",
	"@senly/mcp",
	"@senly/nuxt",
	"@senly/provider",
	"@senly/react",
	"@senly/redis",
	"@senly/sandbox",
	"@senly/schema",
	"@senly/sms",
	"@senly/studio",
	"@senly/svelte",
	"@senly/ui",
	"@senly/vue",
	"@senly/webhooks",
];

const legacyPackages = new Set(
	["billing-core", "errors", "machines", "shared", "std-env", "telemetry"].map(
		(name) => `@senly/${name}`,
	),
);

const distance = (a: string, b: string): number => {
	const rows = Array.from({ length: a.length + 1 }, (_, i) =>
		Array.from({ length: b.length + 1 }, (_, j) =>
			i === 0 ? j : j === 0 ? i : 0,
		),
	);
	for (let i = 1; i <= a.length; i += 1) {
		for (let j = 1; j <= b.length; j += 1) {
			const row = rows[i] ?? [];
			const above = rows[i - 1] ?? [];
			row[j] = Math.min(
				(above[j] ?? 0) + 1,
				(row[j - 1] ?? 0) + 1,
				(above[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				row[j] = Math.min(row[j] ?? 0, (rows[i - 2]?.[j - 2] ?? 0) + 1);
			}
		}
	}
	return rows[a.length]?.[b.length] ?? 0;
};

const head = (name: string): string =>
	name.startsWith("@")
		? (name.slice(1).split("/")[0] ?? "")
		: (name.split(/[-_./]/)[0] ?? "");

const imitates = (name: string): boolean =>
	name.startsWith("@senly/") || head(name).startsWith("senly");

export const looksLikeSenly = (name: string): boolean =>
	imitates(name) || distance(head(name), "senly") <= 1;

export interface UnofficialPackages {
	imitations: string[];
	lookalikes: string[];
}

export const unofficialPackages = (
	names: Iterable<string>,
): UnofficialPackages => {
	const unofficial = [...new Set(names)]
		.filter(
			(name) =>
				looksLikeSenly(name) &&
				!OFFICIAL_PACKAGES.includes(name) &&
				!legacyPackages.has(name),
		)
		.sort();
	return {
		imitations: unofficial.filter(imitates),
		lookalikes: unofficial.filter((name) => !imitates(name)),
	};
};
