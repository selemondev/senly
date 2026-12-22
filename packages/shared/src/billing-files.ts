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

export interface BillingModuleExports {
	billing?: unknown;
	default?: unknown;
}

export const resolveBillingConfig = async <T>(
	module: BillingModuleExports,
	isInstance: (candidate: unknown) => candidate is T,
): Promise<T | undefined> => {
	const value = module.default;
	if (
		!(value instanceof Object) ||
		!("kind" in value) ||
		value.kind !== "senly.config" ||
		!("create" in value) ||
		!(value.create instanceof Function)
	)
		return undefined;
	const instance: unknown = await value.create();
	return isInstance(instance) ? instance : undefined;
};
