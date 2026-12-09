# Changelog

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
