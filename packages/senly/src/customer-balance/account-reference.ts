const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SUFFIX_LENGTH = 8;

export const ACCOUNT_REFERENCE_PREFIX = "ACC-";

const ACCOUNT_REFERENCE_PATTERN = new RegExp(
	`^${ACCOUNT_REFERENCE_PREFIX}[${ALPHABET}]{${SUFFIX_LENGTH}}$`,
);

export const generateAccountReference = (): string => {
	const bytes = crypto.getRandomValues(new Uint8Array(SUFFIX_LENGTH));
	let suffix = "";
	for (const byte of bytes) suffix += ALPHABET[byte & 31];
	return `${ACCOUNT_REFERENCE_PREFIX}${suffix}`;
};

/** Returns the stored form of an account number a payer typed, or null when it cannot be a customer's reference. */
export const normalizeAccountReference = (typed: string): string | null => {
	const reference = typed.trim().toUpperCase();
	return ACCOUNT_REFERENCE_PATTERN.test(reference) ? reference : null;
};
