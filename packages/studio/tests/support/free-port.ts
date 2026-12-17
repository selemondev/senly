export const bootOnFreePort = async <T>(
	start: (port: number) => Promise<T>,
): Promise<T> => start(0);
