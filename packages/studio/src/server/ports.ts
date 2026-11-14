import { createServer } from "node:net";

import { DEFAULT_STUDIO_HOST } from "./security";

export const PORT_RANGE_MIN = 4983;
export const PORT_RANGE_MAX = 4993;

export class StudioPortError extends Error {}

const canBind = (port: number, host: string): Promise<boolean> => {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	const server = createServer();
	server.once("error", () => resolve(false));
	server.listen(port, host, () => server.close(() => resolve(true)));
	return promise;
};

export const pickFreePort = async (
	preferred?: number,
	host: string = DEFAULT_STUDIO_HOST,
): Promise<number> => {
	const candidates: number[] = [];
	if (
		preferred !== undefined &&
		preferred >= PORT_RANGE_MIN &&
		preferred <= PORT_RANGE_MAX
	) {
		candidates.push(preferred);
	} else if (preferred !== undefined) {
		throw new StudioPortError(
			`--port ${preferred} is outside the studio range ${PORT_RANGE_MIN}-${PORT_RANGE_MAX}.`,
		);
	}
	for (let port = PORT_RANGE_MIN; port <= PORT_RANGE_MAX; port++) {
		if (port !== preferred) candidates.push(port);
	}

	for (const port of candidates) {
		if (await canBind(port, host)) return port;
	}
	throw new StudioPortError(
		`No free port in ${PORT_RANGE_MIN}-${PORT_RANGE_MAX}; is another studio connector running?`,
	);
};
