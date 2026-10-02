import {
	DEFAULT_SEQUENCE_TIMEOUT,
	detectPlatform,
	isModifierKey,
	matchesKeyboardEvent,
	normalizeHotkey,
	normalizeKeyName,
	normalizeRegisterableHotkey,
	parseHotkey,
	useHotkey,
	useHotkeySequence,
} from "@tanstack/react-hotkeys";
import type { HotkeySequence, RawHotkey } from "@tanstack/react-hotkeys";
import {
	createContext,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from "react";
import type { ReactNode, RefObject } from "react";

/** One declaration feeds both the ⌘K palette and the hotkeys, so no button can ship that the palette does not know. */
export type StudioAction = {
	id: string;
	label: string;
	group: string;
	/** Hotkey in object form; the string union is too large for TS to spread. */
	hotkey?: RawHotkey;
	sequence?: HotkeySequence;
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
		if (import.meta.env.DEV) {
			for (const [first, second] of findHotkeyConflicts(flat)) {
				console.error(
					`studio: actions "${first}" and "${second}" share a shortcut; only one of them can fire`,
				);
			}
		}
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

export const useRegisterActions = (actions: StudioAction[]): void => {
	const store = useActionStore();
	useEffect(() => store.register(actions), [store, actions]);
};

export const useActions = (): StudioAction[] => {
	const store = useActionStore();
	return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
};

type Platform = "mac" | "windows" | "linux";

const bindingKeys = (action: StudioAction, platform: Platform): string[] => {
	const keys: string[] = [];
	if (action.hotkey !== undefined) {
		keys.push(`key:${normalizeRegisterableHotkey(action.hotkey, platform)}`);
	}
	if (action.sequence !== undefined) {
		const steps = action.sequence.map((step) =>
			normalizeHotkey(step, platform),
		);
		keys.push(`sequence:${steps.join(" ")}`);
	}
	return keys;
};

export const findHotkeyConflicts = (
	actions: StudioAction[],
	platform: Platform = detectPlatform(),
): [string, string][] => {
	const bindings: { id: string; key: string }[] = [];
	for (const action of actions) {
		for (const key of bindingKeys(action, platform)) {
			bindings.push({ id: action.id, key });
		}
	}
	const conflicts: [string, string][] = [];
	for (let i = 0; i < bindings.length; i++) {
		for (let j = i + 1; j < bindings.length; j++) {
			const first = bindings[i];
			const second = bindings[j];
			if (first === undefined || second === undefined) continue;
			if (first.key === second.key && first.id !== second.id) {
				conflicts.push([first.id, second.id]);
			}
		}
	}
	return conflicts;
};

/** Withholds a key that continues a sequence from single-key bindings; otherwise `G` then `E` would both navigate and open Edit. */
export const createSequenceGuard = (
	platform: Platform = detectPlatform(),
	timeout: number = DEFAULT_SEQUENCE_TIMEOUT,
) => {
	let progress = new Map<string, number>();
	let lastMatch = 0;
	return {
		observe(
			sequences: HotkeySequence[],
			event: KeyboardEvent,
			now: number,
		): boolean {
			if (isModifierKey(normalizeKeyName(event.key))) return false;
			const pending = progress.size > 0 && now - lastMatch <= timeout;
			const next = new Map<string, number>();
			for (const sequence of sequences) {
				const id = sequence.join(" ");
				const steps = sequence.map((step) => parseHotkey(step, platform));
				const at = pending ? (progress.get(id) ?? 0) : 0;
				const expected = steps[at];
				const first = steps[0];
				let reached = 0;
				if (
					expected !== undefined &&
					matchesKeyboardEvent(event, expected, platform)
				) {
					reached = at + 1;
				} else if (
					at > 0 &&
					first !== undefined &&
					matchesKeyboardEvent(event, first, platform)
				) {
					reached = 1;
				}
				if (reached > 0 && reached < steps.length) next.set(id, reached);
			}
			progress = next;
			if (next.size > 0) lastMatch = now;
			return pending;
		},
	};
};

// Keys typed into a field belong to the field; the library skips these too.
const isTypingTarget = (target: EventTarget | null): boolean => {
	if (target instanceof HTMLInputElement) {
		return !["button", "submit", "reset"].includes(target.type.toLowerCase());
	}
	if (
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement
	) {
		return true;
	}
	return target instanceof HTMLElement && target.isContentEditable;
};

// Bare keys inside an overlay are meant for it; a Select listbox keeps focus without stopping the keydown, so it is matched here.
const OVERLAY_SELECTOR =
	'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

// Matched on @senly/ui slots, not focus, because a modal can lose focus to <body> while the page stays inert.
const MODAL_SELECTOR = [
	"dialog-content",
	"sheet-content",
	"alert-dialog-content",
	"drawer-content",
]
	.map((slot) => `[data-slot="${slot}"][data-open]`)
	.join(", ");

export const isModalOpen = (): boolean =>
	document.querySelector(MODAL_SELECTOR) !== null;

const belongsToOverlay = (event: KeyboardEvent): boolean =>
	isModalOpen() ||
	(event.target instanceof Element &&
		event.target.closest(OVERLAY_SELECTOR) !== null);

type KeyBinding = StudioAction & { hotkey: RawHotkey };
type SequenceBinding = StudioAction & { sequence: HotkeySequence };

const ActionHotkey = ({
	action,
	claimed,
}: {
	action: KeyBinding;
	claimed: RefObject<KeyboardEvent | null>;
}) => {
	const { hotkey } = action;
	const singleKey =
		hotkey.mod !== true &&
		hotkey.ctrl !== true &&
		hotkey.meta !== true &&
		hotkey.alt !== true;
	useHotkey(hotkey, (event) => {
		if (singleKey && (claimed.current === event || belongsToOverlay(event))) {
			return;
		}
		action.run();
	});
	return null;
};

const ActionSequence = ({ action }: { action: SequenceBinding }) => {
	useHotkeySequence(action.sequence, (event) => {
		if (belongsToOverlay(event)) return;
		action.run();
	});
	return null;
};

export const ActionHotkeys = () => {
	const actions = useActions();
	const keys: KeyBinding[] = [];
	const sequences: SequenceBinding[] = [];
	for (const action of actions) {
		const { hotkey, sequence } = action;
		if (hotkey !== undefined) keys.push({ ...action, hotkey });
		if (sequence !== undefined) sequences.push({ ...action, sequence });
	}

	const sequencesRef = useRef<HotkeySequence[]>([]);
	sequencesRef.current = sequences.map((action) => action.sequence);
	const claimed = useRef<KeyboardEvent | null>(null);

	useEffect(() => {
		const guard = createSequenceGuard();
		const onKeyDown = (event: KeyboardEvent): void => {
			if (isTypingTarget(event.target) || belongsToOverlay(event)) return;
			if (guard.observe(sequencesRef.current, event, Date.now())) {
				claimed.current = event;
			}
		};
		// Window capture runs before the library's document listeners, so a claim settles before single-key bindings see the event.
		window.addEventListener("keydown", onKeyDown, { capture: true });
		return () => {
			window.removeEventListener("keydown", onKeyDown, { capture: true });
		};
	}, []);

	return (
		<>
			{keys.map((action) => (
				<ActionHotkey key={action.id} action={action} claimed={claimed} />
			))}
			{sequences.map((action) => (
				<ActionSequence key={action.id} action={action} />
			))}
		</>
	);
};
