import { OptionalPackageMissingError } from "@senly/errors";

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

// A specifier bundlers can't read keeps uninstalled peers out of app builds, at the cost of never bundling an installed one.
export const importPeer = <Module>(specifier: string): Promise<Module> =>
	import(specifier);

export const importOptionalPackage = async <Module>(
	name: string,
	purpose: string,
	load: () => Promise<Module>,
): Promise<Module> => {
	try {
		return await load();
	} catch (error) {
		if (!isMissingPackage(error, name)) throw error;
		throw new OptionalPackageMissingError(name, purpose, { cause: error });
	}
};
