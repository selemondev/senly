import { OptionalPackageMissingError } from "@senly/errors";
import * as z from "zod";

const NOT_FOUND_CODES = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);
const errorWithCodeSchema = z.object({ code: z.string() });

const isMissingPackage = (error: unknown, name: string): boolean => {
	if (!(error instanceof Error)) return false;
	const parsedCode = errorWithCodeSchema.safeParse(error);
	const notFound =
		(parsedCode.success && NOT_FOUND_CODES.has(parsedCode.data.code)) ||
		/Cannot find (?:package|module)/.test(error.message);
	if (
		notFound &&
		(error.message.includes(`'${name}'`) || error.message.includes(`"${name}"`))
	) {
		return true;
	}
	return error.cause !== undefined && isMissingPackage(error.cause, name);
};

type OptionalPeer =
	| "@aws-sdk/client-s3"
	| "@aws-sdk/s3-request-presigner"
	| "@opentelemetry/api"
	| "bullmq"
	| "drizzle-orm/mysql2"
	| "drizzle-orm/node-postgres";

// A specifier bundlers can't read keeps uninstalled peers out of app builds, at the cost of never bundling an installed one.
export const importPeer = <Module>(specifier: OptionalPeer): Promise<Module> =>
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
