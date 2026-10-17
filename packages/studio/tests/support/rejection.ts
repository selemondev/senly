import { StudioDomainError } from "../../src/lanes/domain/errors";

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
