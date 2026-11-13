import { SenlyError } from "@senly/errors";

const NOT_FOUND_CODES = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

const isMissingPackage = (error: unknown, name: string): boolean => {
	if (!(error instanceof Error)) return false;
	const code = (error as Error & { code?: unknown }).code;
	const notFound =
		(typeof code === "string" && NOT_FOUND_CODES.has(code)) ||
		/Cannot find (?:package|module)/.test(error.message);
	if (
		notFound &&
		(error.message.includes(`'${name}'`) || error.message.includes(`"${name}"`))
	) {
		return true;
	}
	return error.cause !== undefined && isMissingPackage(error.cause, name);
};

export const importOptionalPackage = async <Module>(
	name: string,
	purpose: string,
	load: () => Promise<Module>,
): Promise<Module> => {
	try {
		return await load();
	} catch (error) {
		if (!isMissingPackage(error, name)) throw error;
		throw new SenlyError(
			`${purpose} needs the package "${name}". The package is not installed. Install it with npm install ${name}, pnpm add ${name}, yarn add ${name}, or bun add ${name}.`,
			{ cause: error },
		);
	}
};
