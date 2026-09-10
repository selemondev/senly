import { useHotkey } from "@tanstack/react-hotkeys";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import {
	createContext,
	useContext,
	useEffect,
	useMemo,
	useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";

/**
 * The command registry every Studio surface contributes to. One declaration
 * per action feeds three consumers at once: the ⌘K palette, the global hotkey
 * bindings, and (later) per-page action menus — so a feature cannot ship a
 * button that the palette does not know about.
 */
export type StudioAction = {
	id: string;
	label: string;
	group: string;
	/** Hotkey in object form; the string union is too large for TS to spread. */
	hotkey?: RawHotkey;
	keywords?: string[];
	run: () => void;
};

type ActionStore = {
	register(actions: StudioAction[]): () => void;
	subscribe(listener: () => void): () => void;
	snapshot(): StudioAction[];
};

const createActionStore = (): ActionStore => {
	const contributions = new Map<number, StudioAction[]>();
	const listeners = new Set<() => void>();
	let nextContribution = 0;
	let cached: StudioAction[] = [];

	const recompute = (): void => {
		const flat: StudioAction[] = [];
		for (const actions of contributions.values()) flat.push(...actions);
		cached = flat;
		for (const listener of listeners) listener();
	};

	return {
		register(actions) {
			const id = nextContribution++;
			contributions.set(id, actions);
			recompute();
			return () => {
				contributions.delete(id);
				recompute();
			};
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		// Identity is stable between mutations, which useSyncExternalStore needs.
		snapshot: () => cached,
	};
};

const ActionStoreContext = createContext<ActionStore | null>(null);

export const ActionRegistryProvider = ({
	children,
}: {
	children: ReactNode;
}) => {
	const store = useMemo(createActionStore, []);
	return (
		<ActionStoreContext.Provider value={store}>
			{children}
		</ActionStoreContext.Provider>
	);
};

const useActionStore = (): ActionStore => {
	const store = useContext(ActionStoreContext);
	if (store === null) {
		throw new Error("studio: useActionStore requires ActionRegistryProvider");
	}
	return store;
};

/** Contribute actions for as long as the calling component is mounted. */
export const useRegisterActions = (actions: StudioAction[]): void => {
	const store = useActionStore();
	useEffect(() => store.register(actions), [store, actions]);
};

export const useActions = (): StudioAction[] => {
	const store = useActionStore();
	return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
};

type BoundAction = StudioAction & { hotkey: RawHotkey };

const ActionHotkey = ({ action }: { action: BoundAction }) => {
	useHotkey(action.hotkey, action.run);
	return null;
};

/** Binds every registered action that declares a hotkey. */
export const ActionHotkeys = () => {
	const actions = useActions();
	const bound: BoundAction[] = [];
	for (const action of actions) {
		const hotkey = action.hotkey;
		if (hotkey !== undefined) bound.push({ ...action, hotkey });
	}
	return (
		<>
			{bound.map((action) => (
				<ActionHotkey key={action.id} action={action} />
			))}
		</>
	);
};
