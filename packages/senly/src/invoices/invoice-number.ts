import { SenlyError } from "@senly/errors";

import type { AdapterOperations } from "@/core/db/hooks";
import { isUniqueConstraintViolation } from "@/core/idempotency";

export const DEFAULT_INVOICE_NUMBER_PREFIX = "INV-";

const INVOICE_NUMBER_PREFIX = /^[A-Z0-9][A-Z0-9-]{0,11}$/;

const NUMBER_DIGITS = 6;

export const assertInvoiceNumberPrefix = (prefix: string): void => {
	if (!INVOICE_NUMBER_PREFIX.test(prefix)) {
		throw new SenlyError(
			`invoices.numberPrefix "${prefix}" is invalid: use 1 to 12 uppercase letters, digits or hyphens, starting with a letter or digit, such as "INV-".`,
		);
	}
};

export const formatInvoiceNumber = (prefix: string, value: number): string =>
	`${prefix}${String(value).padStart(NUMBER_DIGITS, "0")}`;

export const finalizedInvoiceNumber = (invoice: {
	id: string;
	number: string | null;
}): string => {
	if (invoice.number === null) {
		throw new Error(`Invoice ${invoice.id} has no number: it is a draft`);
	}
	return invoice.number;
};

type SequenceOperations = Pick<
	AdapterOperations,
	"create" | "findOne" | "increment"
>;

export const createInvoiceNumberAllocator = (
	operations: SequenceOperations,
	prefix: string = DEFAULT_INVOICE_NUMBER_PREFIX,
) => {
	assertInvoiceNumberPrefix(prefix);
	const where = [{ field: "prefix", value: prefix }];

	const ensureSequence = async (): Promise<void> => {
		try {
			await operations.create("invoice_number_sequences", {
				prefix,
				last_value: 0,
			});
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
		}
	};

	// The counter row stays locked until commit, so finalizes run one at a time and a rollback frees its number.
	const nextValue = async (): Promise<number> => {
		const next = await operations.increment(
			"invoice_number_sequences",
			where,
			"last_value",
			1,
		);
		if (next !== null) return next;
		await operations.create("invoice_number_sequences", {
			prefix,
			last_value: 1,
		});
		return 1;
	};

	const allocate = async (): Promise<string> => {
		for (;;) {
			const number = formatInvoiceNumber(prefix, await nextValue());
			const taken = await operations.findOne("invoices", [
				{ field: "number", value: number },
			]);
			if (!taken) return number;
		}
	};

	return { allocate, ensureSequence };
};
