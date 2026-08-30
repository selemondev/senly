export const initializeError = (
	error: Error,
	name: string,
	cause?: unknown,
) => {
	error.name = name;
	if (cause !== undefined) {
		error.cause = cause;
	}

	Object.setPrototypeOf(error, Object.getPrototypeOf(error));
	if (Error.captureStackTrace) {
		Error.captureStackTrace(error, error.constructor);
	}
};

export const normalizeProviderErrorCode = (code: string | number) => {
	return String(code).trim();
};
