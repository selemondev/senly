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

type InvalidKeyError<K extends string> =
	`Invalid error code key: "${K}" - must only contain uppercase letters (A-Z), digits (0-9) and underscores (_)`;

type ValidateErrorCodes<T> = {
	[K in keyof T]: K extends string
		? IsValidUpperSnakeCase<K> extends false
			? InvalidKeyError<K>
			: T[K]
		: T[K];
};

export type RawError<K extends string = string> = {
	readonly code: K;
	message: string;
};

export const defineErrorCodes = <
	T extends Record<string, string>,
	R extends {
		[K in keyof T & string]: RawError<K>;
	},
>(
	codes: ValidateErrorCodes<T>,
): R => {
	// SAFETY: Object.fromEntries widens keys to string, but each entry preserves its key from `codes` as a RawError<K>.
	return Object.fromEntries(
		Object.entries(codes).map(([key, value]) => [
			key,
			{
				code: key,
				message: value,
				toString: () => key,
			},
		]),
	) as R;
};
