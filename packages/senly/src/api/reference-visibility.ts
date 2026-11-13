export const isHiddenFromReference = (metadata: unknown): boolean =>
	typeof metadata === "object" &&
	metadata !== null &&
	"hideFromReference" in metadata &&
	metadata.hideFromReference === true;
