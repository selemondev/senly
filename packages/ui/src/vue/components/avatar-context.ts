import type { InjectionKey, Ref } from "vue";

export type ImageLoadingStatus = "idle" | "loading" | "loaded" | "error";

export const avatarStatusKey: InjectionKey<Ref<ImageLoadingStatus>> = Symbol(
	"senly-avatar-status",
);
