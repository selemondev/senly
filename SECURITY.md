# Security Policy

Security is a fundamental part of Senly's design and development.
As an open-source framework for building billing infrastructure,
Senly recognizes the importance of protecting financial data,
application integrity, and the systems built on top of it.

We welcome responsible security research and appreciate the work
of researchers who help identify and address vulnerabilities
across the Senly ecosystem.

## Supported Versions

Security fixes are provided for the latest supported release
of Senly and its publicly distributed packages.

We recommend keeping all Senly packages up to date and reviewing
release notes for security-related changes.

## Reporting a Vulnerability

If you discover a potential security vulnerability in Senly,
please report it privately through one of the following channels:

- Email: [oss@senly.dev](mailto:oss@senly.dev)
- [GitHub Private Vulnerability Reporting](https://github.com/selemondev/senly/security/advisories/new)

Do not disclose security vulnerabilities through public GitHub
issues, discussions, pull requests, social media, or other
public communication channels before coordinated disclosure.

If you are uncertain whether an issue constitutes a security
vulnerability, we encourage you to report it privately.

## Scope

This policy applies to the Senly ecosystem, including:

- Billing engine and financial resource lifecycles.
- Payment integrations and transaction reconciliation.
- Database schemas, migrations, and storage adapters.
- Usage ingestion, metering, and entitlement enforcement.
- Webhook signing, verification, and delivery.
- Authentication and authorization boundaries.
- Plugin architecture and extension mechanisms.
- Client-side billing components and interface primitives.
- CLI, Studio, Sandbox, and MCP tooling.
- Telemetry collection and data privacy.
- Official package distribution and release infrastructure.
- Official Senly services and documentation infrastructure.

Vulnerabilities in third-party dependencies should also be
reported when they directly affect the security of Senly
or applications integrating it.

## Vulnerability Report Requirements

To help us investigate and reproduce the vulnerability,
please include as much of the following information as possible:

- Affected packages, versions, and components.
- A clear description of the vulnerability.
- Relevant deployment or runtime configuration.
- Prerequisites required to reproduce the issue.
- Reproduction steps or a minimal proof of concept.
- Expected behavior and observed behavior.
- Potential security impact and affected trust boundaries.
- Relevant logs, screenshots, or supporting evidence.
- Suggested mitigations or remediation, if available.

Please use synthetic data and controlled environments when
demonstrating vulnerabilities.

Do not include production credentials, private keys, access
tokens, customer information, payment details, or other
sensitive information in vulnerability reports.

## Responsible Security Research

Security research should be conducted in good faith, with
reasonable care to avoid harm to users, maintainers, and
third-party systems.

Researchers are expected to:

- Conduct testing against systems they own or are explicitly
  authorized to assess.
- Use local environments, test accounts, and simulated
  financial transactions wherever possible.
- Avoid accessing, modifying, or disclosing another party's data.
- Avoid initiating unauthorized financial transactions.
- Avoid disrupting service availability or infrastructure.
- Minimize the collection and retention of sensitive information.
- Stop testing if unintended access to sensitive data or
  production systems occurs.
- Report discovered vulnerabilities promptly and privately.

This policy does not authorize testing against third-party
applications, deployments, payment providers, or infrastructure
without the permission of their respective operators.

## Vulnerability Handling

Reports are evaluated according to their technical validity,
exploitability, potential impact, and affected components.

The vulnerability handling process may include:

1. Acknowledging receipt of the report.
2. Investigating and reproducing the reported behavior.
3. Determining affected packages and versions.
4. Assessing severity and potential impact.
5. Developing and validating appropriate remediation.
6. Preparing security fixes and mitigation guidance.
7. Coordinating disclosure with the reporting researcher.
8. Publishing a security advisory when appropriate.

Response and remediation times depend on the severity,
complexity, and scope of the vulnerability.

We aim to maintain clear communication with researchers
throughout the investigation and disclosure process.

## Coordinated Vulnerability Disclosure

We request that researchers allow a reasonable opportunity
for investigation and remediation before publicly disclosing
a vulnerability.

Disclosure timing should be coordinated with the maintainers,
taking into consideration:

- Vulnerability severity and exploitability.
- Availability of security fixes or mitigations.
- Impact on downstream applications and integrations.
- Time required for affected users to update their systems.

Security advisories may include affected versions, vulnerability
details, remediation instructions, mitigation guidance, and
CVE identifiers where applicable.

Researchers may be credited in published advisories with
their permission.

## Financial and Operational Security

Senly provides programmable billing infrastructure that
operates within application-controlled environments.

Applications integrating Senly remain responsible for
the security of their deployment, including:

- Application authentication and authorization.
- Database and infrastructure access controls.
- Payment credentials and cryptographic key management.
- Network security and trusted execution boundaries.
- Financial transaction authorization.
- Customer data protection.
- Backup, recovery, and operational security.
- Applicable regulatory and compliance obligations.

The [Senly documentation](https://senly.dev/docs) provides
configuration guidance and security considerations for
individual packages and integrations.

## Security Advisories

Published security advisories are available through the
[GitHub Security Advisories](https://github.com/selemondev/senly/security/advisories)
page.

Users and downstream maintainers are encouraged to monitor
security advisories and release notes for updates affecting
their deployments.

## Recognition

We appreciate responsible vulnerability disclosures and
the contributions of the security research community.

Researchers who assist in identifying and resolving security
vulnerabilities may receive public acknowledgment, subject
to their preference.

## Contact

For security-related matters:

**[oss@senly.dev](mailto:oss@senly.dev)**

For general bugs, feature requests, and non-security-related
issues, please use [GitHub Issues](https://github.com/selemondev/senly/issues).

---

Security is a shared responsibility between Senly, its
contributors, and the developers building on top of its
infrastructure.
