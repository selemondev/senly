import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import { Input } from "@senly/ui/input";
import { Kbd } from "@senly/ui/kbd";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import {
	Fragment,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { useActions } from "./action-registry";
import type { StudioAction } from "./action-registry";

const matches = (action: StudioAction, query: string): boolean => {
	if (query === "") return true;
	const needle = query.toLowerCase();
	if (action.label.toLowerCase().includes(needle)) return true;
	if (action.group.toLowerCase().includes(needle)) return true;
	for (const keyword of action.keywords ?? []) {
		if (keyword.toLowerCase().includes(needle)) return true;
	}
	return false;
};

const groupOrder = (actions: StudioAction[]): string[] => {
	const seen: string[] = [];
	for (const action of actions) {
		if (!seen.includes(action.group)) seen.push(action.group);
	}
	return seen;
};

export const CommandPalette = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const actions = useActions();
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);

	const visible: StudioAction[] = [];
	for (const action of actions) {
		if (matches(action, query)) visible.push(action);
	}
	const active = visible[Math.min(activeIndex, visible.length - 1)];

	// An action runs once the palette has finished closing, after focus is
	// back where it was, so an action that moves focus or opens a sheet of its
	// own is not undone by the return.
	const chosen = useRef<StudioAction | null>(null);

	// The dialog's own return focus swaps a non-tabbable element (the route's
	// `main`, focused after navigation) for its first tabbable descendant, so
	// the next J would type into a search box instead of moving rows. Record
	// the element before the popup mounts and put focus back on it ourselves.
	const opener = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!open) return;
		const focused = document.activeElement;
		opener.current =
			focused instanceof HTMLElement && focused !== document.body
				? focused
				: null;
	}, [open]);

	useEffect(() => {
		if (!open) return;
		// Reopening before the close finished cancels it without a completion
		// callback; a choice left pending would run on the next plain dismiss.
		chosen.current = null;
		setQuery("");
		setActiveIndex(0);
		// The dialog mounts its content on open, so the ref is live here.
		inputRef.current?.focus();
	}, [open]);

	const choose = (action: StudioAction): void => {
		chosen.current = action;
		onOpenChange(false);
	};

	const runActive = (): void => {
		if (active !== undefined) choose(active);
	};

	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			onOpenChangeComplete={(isOpen) => {
				if (isOpen) return;
				const returnTo = opener.current;
				opener.current = null;
				if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
				const action = chosen.current;
				chosen.current = null;
				action?.run();
			}}
		>
			<DialogContent
				className="studio-palette"
				showClose={false}
				finalFocus={false}
			>
				<DialogTitle className="studio-visually-hidden">
					Command palette
				</DialogTitle>
				<Input
					ref={inputRef}
					placeholder="Search actions…"
					value={query}
					// The palette owns arrow/enter so the roving highlight stays in
					// sync with the rendered list; Escape is Base UI's to handle.
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0 ? 0 : (index + 1) % visible.length,
							);
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0
									? 0
									: (index - 1 + visible.length) % visible.length,
							);
						} else if (event.key === "Enter") {
							event.preventDefault();
							runActive();
						}
					}}
					role="combobox"
					aria-expanded={visible.length > 0}
					aria-autocomplete="list"
					aria-controls={listId}
					aria-activedescendant={
						active === undefined ? undefined : `${listId}-${active.id}`
					}
					aria-label="Search actions"
				/>
				<div className="studio-palette__list" id={listId} role="listbox">
					{visible.length === 0 ? (
						<p className="studio-palette__empty">No actions match “{query}”.</p>
					) : (
						groupOrder(visible).map((group) => (
							<div className="studio-palette__group" key={group}>
								<p className="studio-palette__group-label">{group}</p>
								{visible.map((action) =>
									action.group === group ? (
										<button
											type="button"
											key={action.id}
											id={`${listId}-${action.id}`}
											role="option"
											aria-selected={action.id === active?.id}
											data-active={
												action.id === active?.id ? "true" : undefined
											}
											className="studio-palette__item"
											onMouseMove={() =>
												setActiveIndex(visible.indexOf(action))
											}
											onClick={() => choose(action)}
										>
											<span>{action.label}</span>
											{action.hotkey === undefined ? null : (
												<Kbd>{formatForDisplay(action.hotkey)}</Kbd>
											)}
											{action.sequence === undefined ? null : (
												<span>
													{action.sequence.map((step, index) => (
														<Fragment key={step}>
															{index > 0 ? " then " : null}
															<Kbd>{formatForDisplay(step)}</Kbd>
														</Fragment>
													))}
												</span>
											)}
										</button>
									) : null,
								)}
							</div>
						))
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
};
