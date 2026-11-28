import { ApiError } from "@senly/errors";

export const OPERATOR_ACTOR_MIN_LENGTH = 3;
export const OPERATOR_ACTOR_MAX_LENGTH = 64;
export const RESERVED_STUDIO_ACTOR_PREFIX = "studio:";

export const OPERATOR_ACTOR_LENGTH_MESSAGE = `actor must be between ${OPERATOR_ACTOR_MIN_LENGTH} and ${OPERATOR_ACTOR_MAX_LENGTH} characters`;
export const OPERATOR_ACTOR_PREFIX_MESSAGE = `actor must not start with '${RESERVED_STUDIO_ACTOR_PREFIX}'`;

const hasValidLength = (actor: string): boolean =>
	actor.length >= OPERATOR_ACTOR_MIN_LENGTH &&
	actor.length <= OPERATOR_ACTOR_MAX_LENGTH;

const isReserved = (actor: string): boolean =>
	actor.toLowerCase().startsWith(RESERVED_STUDIO_ACTOR_PREFIX);

export const isValidOperatorActor = (actor: string): boolean => {
	const trimmed = actor.trim();
	return hasValidLength(trimmed) && !isReserved(trimmed);
};

export const validateOperatorActor = (actor: string): string => {
	const trimmed = actor.trim();
	const message = !hasValidLength(trimmed)
		? OPERATOR_ACTOR_LENGTH_MESSAGE
		: isReserved(trimmed)
			? OPERATOR_ACTOR_PREFIX_MESSAGE
			: null;
	if (message !== null) {
		throw new ApiError(message, "OPERATOR_ACTOR_INVALID", 400, {
			param: "actor",
			location: "body",
		});
	}
	return trimmed;
};
