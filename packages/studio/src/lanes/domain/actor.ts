import type { StudioEnvironment } from "../../server/handshake";

export const studioActor = (environment: StudioEnvironment): string =>
	`studio:${environment}`;
