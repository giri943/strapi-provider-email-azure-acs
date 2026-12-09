# Security notes

What the provider protects against, how it handles secrets and personal data, and where its limits are.

## What it protects against

The provider sits between Strapi (and every plugin that sends email through it) and Azure Communication Services. It assumes that values in a message, such as a recipient typed into a form, a name or a file, may come from an untrusted user. It makes sure that such values cannot:

- add mail headers or recipients (header injection),
- make the server read a local file or fetch a URL,
- send from an address the site owner did not allow,
- push the access key or recipients' addresses into logs or API responses.

It does **not** protect against someone with access to the server, its environment variables or the Azure subscription, or against code in your project that builds a harmful message on purpose (for example, HTML with a phishing link). Escaping user input in your HTML templates is your code's job.

## Secrets

- The connection string or access key is read once at startup and kept only in the Azure SDK client. It is never logged, never put in an error message, and never included in a startup error, even when it is malformed.
- Every error message is passed through a filter that replaces `accesskey=`, `sig=`, `signature=`, `key=`, `secret=`, `token=`, `password=` values and `Authorization` header values with `<redacted>`, so a key cannot leak even when the Azure SDK quotes it (it does, for an invalid connection string).
- The Azure SDK's own error object holds the signed HTTP request. It is not attached to the thrown `EmailError` (no `cause`), so a logger that serialises errors cannot print it. Only the HTTP status, the ACS error code and the operation id are kept.
- Microsoft Entra ID auth (managed identity, workload identity) needs no secret at all. Prefer it in Azure-hosted deployments.
- The endpoint must use `https`, and URLs with credentials, a query string or a fragment are refused.

## Input validation

Every message is checked before any network call. A refused message throws `EmailError` with code `INVALID_MESSAGE`, and nothing is sent.

| Input | Check |
|---|---|
| Addresses (`from`, `to`, `cc`, `bcc`, `replyTo`) | Parsed with a hand-written splitter and simple anchored patterns that run in linear time (no ReDoS). Each address must be a valid `local@domain.tld`, at most 254 characters. Control characters, including CR and LF, are refused anywhere in an address or display name. Duplicates are dropped. |
| Sender | Exactly one address. When `allowedSenders` is set, it must be on that list or be `defaultFrom`. ACS also refuses senders outside verified domains. |
| Recipient count | At most `maxRecipients` (default 50) across `to`, `cc` and `bcc`, so one call cannot be used for bulk mail. |
| Subject | Required. CR and LF are folded into spaces, other control characters removed, at most 998 characters. |
| Body | `text` or `html` required, both must be strings. |
| Custom headers | At most 50. Names must be valid header tokens; values may not contain control characters. Headers that ACS sets itself, such as `From`, `To`, `Bcc`, `Reply-To`, `Subject`, `Content-Type`, `DKIM-Signature` and `Authentication-Results`, are refused, so they cannot be spoofed. |
| Attachments | At most 100. `path` and `href` are refused: the provider never reads a server file or fetches a URL for a caller (no local file disclosure, no SSRF). File names are reduced to their last path segment and may not contain control characters. Content types must be a valid `type/subtype`. Base64 is validated. |
| Size | The whole request, attachments included, must fit `maxMessageBytes` (default 10 MB). |

Error messages from validation never repeat the rejected value, because it may be personal data.

## Privacy

- Open and click tracking is off by default (`disableUserEngagementTracking: true`).
- Recipient addresses are masked in every error message: `jane.doe@example.com` becomes `j***@example.com`. Invalid addresses are not quoted at all.
- The provider writes nothing to the log itself. It throws errors and leaves logging to Strapi and the calling plugin.

## Reliability

- `send()` waits until ACS has accepted the message (or until `sendTimeoutMs`), so a failure reaches the caller instead of being lost.
- Each send gets its own operation id, returned as `messageId` and included in `TIMEOUT` and `SEND_FAILED` errors, so a message can be traced in ACS.
- The provider does not resend messages. The Azure SDK retries network errors, `429` and `5xx` with backoff. A second retry layer could deliver the same email twice once ACS had already accepted it.
- A bad configuration stops Strapi at startup with a message that names the field, instead of failing at the first send.
- `verify()` (Settings > Email > Test connection) makes one signed `GET` to the configured endpoint for a non-GUID operation id. It sends no email, reads nothing back but the status code, and times out after 15 seconds. The endpoint comes from configuration only, never from the request.

## Dependencies

Runtime dependencies are Microsoft's `@azure/communication-email` (stable release), `@azure/communication-common`, `@azure/core-auth`, `@azure/core-rest-pipeline` and `@azure/identity`, all declared in `package.json`. `@azure/identity` is loaded only when an Entra ID auth type is used. There are no install scripts. `npm audit` reports no vulnerabilities at release, for runtime and development dependencies.

## OWASP Top 10 (2025)

| Category | Status | How the provider handles it |
|---|---|---|
| A01 Broken Access Control | Addressed | Optional `allowedSenders` limits which addresses can send. Attachments cannot read server files (`path`) or fetch URLs (`href`), which also rules out SSRF through the provider. The endpoint comes only from configuration and must be `https`. Who may call `send()` is decided by your Strapi routes and permissions. |
| A02 Security Misconfiguration | Addressed | Safe defaults: tracking off, `waitUntilDone` on, ACS limits for recipients and size. Config is validated at startup and a wrong value stops the boot with a precise message. Plain `http` endpoints are refused. |
| A03 Software Supply Chain Failures | Addressed | Five runtime dependencies, all from Microsoft and all stable releases. No install scripts. Lockfile committed, `npm audit` clean, CI runs audit, type-check, tests and build on Node 20, 22 and 24. |
| A04 Cryptographic Failures | Addressed | All traffic to ACS is TLS (`https` enforced). Requests are signed by the Azure SDK (HMAC-SHA256 or Entra ID tokens). Keys are held in memory only and never logged. |
| A05 Injection | Addressed | Header injection is blocked: control characters are refused in addresses, display names, header names and values, and file names, and folded out of subjects. Reserved headers cannot be set. Validation patterns are linear-time, and inputs are length-capped before parsing. The message is sent as JSON through the SDK, never built as raw MIME. |
| A06 Insecure Design | Addressed | No automatic resend, so no duplicate emails. Recipient cap prevents use as a bulk mailer. Timeouts tell the caller that delivery is uncertain instead of hiding it. |
| A07 Authentication Failures | Addressed | Supports Entra ID (managed identity, workload identity, service principal), so production can run without a shared key. Connection strings and keys are checked for shape at startup. |
| A08 Software or Data Integrity Failures | Addressed | No untrusted data is deserialised; inputs are type-checked field by field. Base64 attachment content is validated. The published package contains only the compiled `dist`, docs and licence. |
| A09 Security Logging and Alerting Failures | Addressed | Every failure is thrown with a stable code, HTTP status, ACS error code and operation id, so callers can log and alert on it. Secrets and recipient addresses are removed from messages first. |
| A10 Mishandling of Exceptional Conditions | Addressed | Every failure path, including timeouts, network errors, failed sends and failed polling, ends in a typed `EmailError`. Nothing is swallowed, and no raw SDK error leaves the provider. Invalid input fails before any network call. |

## Known limits

- ACS sets the sender display name from the domain's MailFrom settings; a display name in `from` is ignored.
- `allowedSenders` is empty by default, so any sender on a verified domain can be used by code that calls `send()`. Set it when several teams share one ACS resource.
- The provider cannot check what your HTML says. Escape user input in templates.
- A `TIMEOUT` means delivery is unknown. Check the operation id in ACS before sending again.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on [giri943/strapi-provider-email-azure-acs](https://github.com/giri943/strapi-provider-email-azure-acs/security), not a public issue.
