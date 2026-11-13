const BILLING_FILE_STEMS = [
	"src/billing",
	"lib/billing",
	"billing",
	"src/lib/billing",
	"server/utils/billing",
	"src/lib/server/billing",
	"app/lib/billing.server",
] as const;

export const BILLING_FILE_CANDIDATES: readonly string[] = [
	...BILLING_FILE_STEMS.map((stem) => `${stem}.ts`),
	...BILLING_FILE_STEMS.map((stem) => `${stem}.js`),
];
