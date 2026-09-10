import { Badge } from "@senly/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@senly/ui/card";

import { useConnection } from "../shell/connection";

const Fact = ({ label, value }: { label: string; value: string }) => (
	<div className="studio-fact">
		<dt>{label}</dt>
		<dd>{value}</dd>
	</div>
);

export const OverviewPage = () => {
	const { handshake, client } = useConnection();

	return (
		<div className="studio-page">
			<div className="studio-page__head">
				<h1 className="studio-page__title">{handshake.appName}</h1>
				<Badge variant="secondary">{handshake.environment}</Badge>
				{handshake.readOnly ? (
					<Badge variant="secondary">read-only</Badge>
				) : null}
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Connection</CardTitle>
				</CardHeader>
				<CardContent>
					<dl className="studio-facts">
						<Fact label="Connector" value={client.target} />
						<Fact
							label="Connector version"
							value={handshake.connectorVersion}
						/>
						<Fact label="Protocol" value={handshake.protocolVersion} />
						<Fact label="API version" value={handshake.apiVersion} />
					</dl>
				</CardContent>
			</Card>
		</div>
	);
};
