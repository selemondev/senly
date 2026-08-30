import { SenlyError } from "@senly/errors";
import type { SenlyDBSchema } from "./db.interface";

/**
 * Refactor notes:
 * - Reduced the model lookup to a single return path without changing resolution behavior.
 */
export const initGetDefaultModelName =
	({ schema }: { schema: SenlyDBSchema }) =>
	(model: string) => {
		const defaultModelName =
			(schema[model] && model) ||
			Object.entries(schema).find(
				([, schemaModel]) => schemaModel.modelName === model,
			)?.[0];

		if (!defaultModelName) {
			throw new SenlyError(`Model "${model}" not found in schema`);
		}

		return defaultModelName;
	};
