import { createContext } from "svelte";

export const [getNavigationMenuOpen, setNavigationMenuOpen] =
	createContext<() => boolean>();
