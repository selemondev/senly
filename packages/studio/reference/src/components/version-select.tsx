export const VersionSelect = (props: {
	versions: readonly string[];
	value: string;
	current: string;
	onChange: (version: string) => void;
}) => (
	<label className="block">
		<span className="text-xs font-medium tracking-wide text-fd-muted-foreground uppercase">
			API version
		</span>
		<select
			value={props.value}
			onChange={(event) => {
				props.onChange(event.currentTarget.value);
			}}
			className="mt-1 w-full rounded-md border border-fd-border bg-fd-background px-2 py-1.5 font-mono text-sm text-fd-foreground"
		>
			{props.versions.map((version) => (
				<option key={version} value={version}>
					{version}
					{version === props.current ? " (current)" : ""}
				</option>
			))}
		</select>
	</label>
);
