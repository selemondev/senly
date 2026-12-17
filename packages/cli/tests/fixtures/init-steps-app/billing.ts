declare global {
	var __senlyInitStepsDatabase: { schema: object; pool: object };
}

export const billing = {
	$schema: globalThis.__senlyInitStepsDatabase.schema,
	options: { database: globalThis.__senlyInitStepsDatabase.pool },
};
