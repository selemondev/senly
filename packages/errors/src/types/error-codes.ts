type UpperLetter =
	| "A"
	| "B"
	| "C"
	| "D"
	| "E"
	| "F"
	| "G"
	| "H"
	| "I"
	| "J"
	| "K"
	| "L"
	| "M"
	| "N"
	| "O"
	| "P"
	| "Q"
	| "R"
	| "S"
	| "T"
	| "U"
	| "V"
	| "W"
	| "X"
	| "Y"
	| "Z";
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
type SpecialCharacter = "_";

type IsValidUpperSnakeCase<S extends string> = S extends `${infer F}${infer R}`
	? F extends UpperLetter | Digit | SpecialCharacter
		? IsValidUpperSnakeCase<R>
		: false
	: true;

type ValidateErrorCodes<T> = {
	[K in keyof T]: K extends string | number
		? K extends ""
			? never
			: IsValidUpperSnakeCase<`${K}`> extends true
				? T[K]
				: never
		: never;
};

export type RawError<K extends string = string> = {
	readonly code: K;
	readonly message: string;
};

type ErrorCodes<T> = {
	readonly [K in keyof T & (string | number) as `${K}`]: RawError<`${K}`>;
};

export const defineErrorCodes = <T extends Record<string, string>>(
	codes: ValidateErrorCodes<T>,
): ErrorCodes<T> => {
	const entries = Object.entries(codes).map(([code, message]) => {
		if (!/^[A-Z0-9_]+$/.test(code))
			throw new TypeError(
				"Use uppercase letters, digits and underscores in error codes.",
			);
		// oxlint-disable-next-line anti-slop/no-runtime-typeof -- JavaScript callers can supply non-string messages.
		if (typeof message !== "string" || !message.trim())
			throw new TypeError(`Expected a message for error "${code}".`);
		return [
			code,
			Object.freeze({ code, message, toString: () => code }),
		] as const;
	});
	const catalog: Record<string, RawError> = Object.fromEntries(entries);
	// SAFETY: every own string key is copied into the corresponding frozen value.
	return Object.freeze(catalog) as ErrorCodes<T>;
};
