import { EmailClient, type EmailClientOptions } from '@azure/communication-email';
import { createCommunicationAuthPolicy, parseClientArguments } from '@azure/communication-common';
import { AzureKeyCredential, type KeyCredential, type TokenCredential } from '@azure/core-auth';
import {
  createDefaultHttpClient,
  createEmptyPipeline,
  createHttpHeaders,
  createPipelineRequest,
} from '@azure/core-rest-pipeline';
import type { ResolvedOptions } from './config';
import { ConfigError, EmailError, PACKAGE_NAME, redact } from './errors';
import type { AuthOptions, AuthType } from './types';

/** API version the bundled SDK speaks; used only for the connection check. */
const API_VERSION = '2025-09-01';
const VERIFY_TIMEOUT_MS = 15_000;

// Loaded only for Entra ID auth, so connection-string setups never pay for it at startup.
const identity = (): typeof import('@azure/identity') => require('@azure/identity');

export interface ClientParts {
  endpoint: string;
  credential: KeyCredential | TokenCredential;
}

export const createTokenCredential = (auth: AuthOptions): TokenCredential | undefined => {
  switch (auth.type) {
    case 'managedIdentity': {
      const { ManagedIdentityCredential } = identity();
      return auth.clientId ? new ManagedIdentityCredential({ clientId: auth.clientId }) : new ManagedIdentityCredential();
    }
    case 'workloadIdentity': {
      const { WorkloadIdentityCredential } = identity();
      return new WorkloadIdentityCredential({ clientId: auth.clientId, tenantId: auth.tenantId });
    }
    case 'servicePrincipal': {
      const { ClientSecretCredential } = identity();
      return new ClientSecretCredential(auth.tenantId, auth.clientId, auth.clientSecret);
    }
    case 'defaultAzureCredential': {
      const { DefaultAzureCredential } = identity();
      return new DefaultAzureCredential(
        auth.managedIdentityClientId ? { managedIdentityClientId: auth.managedIdentityClientId } : {}
      );
    }
    case 'tokenCredential':
      return auth.credential;
    default:
      return undefined;
  }
};

/** One endpoint and credential, shared by sending and the connection check. */
export const createClientParts = (auth: AuthOptions): ClientParts => {
  if (auth.type === 'connectionString') {
    const { url, credential } = parseClientArguments(auth.connectionString);
    return { endpoint: url, credential };
  }
  if (auth.type === 'accessKey') return { endpoint: auth.endpoint, credential: new AzureKeyCredential(auth.accessKey) };
  try {
    return { endpoint: auth.endpoint, credential: createTokenCredential(auth) as TokenCredential };
  } catch (error) {
    throw new ConfigError(`Could not set up ${auth.type} auth: ${redact((error as Error)?.message ?? error)}`);
  }
};

export const createEmailClient = (parts: ClientParts, options: ResolvedOptions): EmailClient => {
  const clientOptions: EmailClientOptions = {
    retryOptions: { maxRetries: options.maxRetries },
    userAgentOptions: { userAgentPrefix: PACKAGE_NAME },
  };
  return new EmailClient(parts.endpoint, parts.credential as TokenCredential, clientOptions);
};

/**
 * Not a GUID on purpose. ACS checks the credentials first (401 Denied when wrong) and only then the id
 * (400 InvalidOperationId), so the answer is quick and nothing is sent. A well-formed but unknown GUID
 * is worse: ACS holds the request until its gateway gives up with 504 after about 30 seconds.
 */
const CHECK_OPERATION_ID = 'connection-check';

/** Checks that ACS is reachable and accepts the credentials, without sending anything. */
export const verifyConnection = async (parts: ClientParts): Promise<void> => {
  const pipeline = createEmptyPipeline();
  pipeline.addPolicy(createCommunicationAuthPolicy(parts.credential));
  const request = createPipelineRequest({
    url: `${parts.endpoint.replace(/\/+$/, '')}/emails/operations/${CHECK_OPERATION_ID}?api-version=${API_VERSION}`,
    method: 'GET',
    headers: createHttpHeaders({ accept: 'application/json' }),
    abortSignal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
  });

  let status: number;
  try {
    status = (await pipeline.sendRequest(createDefaultHttpClient(), request)).status;
  } catch (error) {
    const name = (error as Error)?.name;
    const reason = name === 'AbortError' || name === 'TimeoutError' ? `no answer within ${VERIFY_TIMEOUT_MS} ms` : (error as Error)?.message;
    throw new EmailError('CONNECTION_FAILED', `Could not reach ACS: ${reason ?? error}`);
  }
  // Past authentication: the id is refused (400) or unknown (404).
  if (status === 400 || status === 404 || (status >= 200 && status < 300)) return;
  if (status === 401 || status === 403) {
    throw new EmailError(
      'CONNECTION_FAILED',
      `ACS refused the credentials (HTTP ${status}). Check the access key, or the identity's role on the ACS resource.`,
      { statusCode: status }
    );
  }
  if (status === 429) {
    throw new EmailError('CONNECTION_FAILED', 'ACS is rate limiting this resource (HTTP 429). Try again in a minute.', { statusCode: status });
  }
  throw new EmailError('CONNECTION_FAILED', `ACS answered with HTTP ${status}. Try again later.`, { statusCode: status });
};

const AUTH_LABEL: Record<AuthType, string> = {
  connectionString: 'Access key (connection string)',
  accessKey: 'Access key',
  managedIdentity: 'Managed identity',
  workloadIdentity: 'Workload identity',
  servicePrincipal: 'Service principal',
  defaultAzureCredential: 'DefaultAzureCredential',
  tokenCredential: 'Token credential',
};

/** What Strapi's Settings > Email page shows under "Provider capabilities" (Strapi 5.5x and later). */
export const describeCapabilities = (parts: ClientParts, auth: AuthOptions) => {
  const url = new URL(parts.endpoint);
  return {
    transport: { host: url.hostname, port: Number(url.port || 443), secure: true },
    auth: { type: AUTH_LABEL[auth.type] },
    features: ['requireTLS'],
  };
};
