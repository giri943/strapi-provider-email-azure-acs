# Changelog

## 1.0.2

Docs only, no code changes.

- Shorter README. The full option list, sign-in methods, error codes and troubleshooting moved to `docs/configuration.md`; development and the playground to `docs/development.md`.
- `npm fund` now points to GitHub Sponsors.
- README demo video re-recorded at full resolution, with a sharper preview.

## 1.0.1

- Requires Node.js 22 or later. The Azure SDK packages this provider depends on (`@azure/communication-common` 2.5, `@azure/core-auth` 1.11, `@azure/core-rest-pipeline` 1.25, `@azure/identity` 4.13.2 and later) dropped Node 20, which reached end of life in April 2026, so 1.0.0 already failed to install on Node 20 with yarn. `engines` now says so. No code changes.
- README demo video in a light theme.

## 1.0.0

First stable release. Same as 1.0.0-beta.0, plus:

- **New:** `verify()`, used by **Settings > Email > Test connection** on Strapi 5.5x and later. Checks that ACS is reachable and accepts the credentials without sending an email, and fails with `EmailError` code `CONNECTION_FAILED`.
- **New:** `getCapabilities()`, shown under *Provider capabilities* in Settings > Email: the ACS host, TLS, and the auth type.
- Docs: demo video, and a `playground/` Strapi app with a local ACS stand-in for trying the provider without an Azure resource.
- Dependencies: `@azure/communication-common` and `@azure/core-rest-pipeline` are now declared directly; both were already installed through `@azure/communication-email`.

## 1.0.0-beta.0

First release.

- Strapi v5 email provider for Azure Communication Services Email, on the stable `@azure/communication-email` SDK.
- Auth: connection string, endpoint + access key, managed identity, workload identity, service principal, `DefaultAzureCredential`, custom `TokenCredential`.
- `to`, `cc`, `bcc`, `replyTo` as strings, `"Name <address>"`, comma-separated lists, `{ address, displayName }`, `{ email, name }` or arrays.
- Attachments in the Strapi / nodemailer and ACS shapes, inline images through `cid` / `contentId`.
- Validation against header injection, unsafe attachments (`path` and `href` refused), oversized messages and too many recipients.
- Access keys, signatures and recipient addresses are removed from every error message; the raw Azure error is never attached.
- Open and click tracking off by default.
- Typed `EmailError` with codes `INVALID_MESSAGE`, `SEND_FAILED` and `TIMEOUT`, the HTTP status, the ACS error code and the operation id.
- Config validated at startup with messages that name the field.
