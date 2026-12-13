export const billingFuzzSeed = (defaultSeed: number): number => {
	const input = process.env.SENLY_FUZZ_SEED;
	if (input === undefined) return defaultSeed;
	const seed = Number(input);
	if (
		!/^-?\d+$/u.test(input) ||
		seed < -2_147_483_648 ||
		seed > 2_147_483_647
	) {
		throw new RangeError("SENLY_FUZZ_SEED must be a signed 32-bit integer");
	}
	return seed;
};
