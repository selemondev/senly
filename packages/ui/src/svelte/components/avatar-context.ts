import { createContext } from "svelte";

export type ImageLoadingStatus = "idle" | "loading" | "loaded" | "error";

export interface AvatarState {
	status: ImageLoadingStatus;
}

export const [getAvatar, setAvatar] = createContext<AvatarState>();
