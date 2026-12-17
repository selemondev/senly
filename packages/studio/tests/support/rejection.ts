import { StudioDomainError } from "../../src/lanes/domain/errors";

// STRUCTURAL: rejection discards any resolved value from arbitrary domain calls and only verifies rejection with StudioDomainError.
export const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the call to reject, but it resolved");
};
