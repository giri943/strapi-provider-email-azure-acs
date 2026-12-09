import { EmailClient, type EmailClientOptions } from '@azure/communication-email';
import { AzureKeyCredential, type TokenCredential } from '@azure/core-auth';
import type { ResolvedOptions } from './config';
import { ConfigError, PACKAGE_NAME, redact } from './errors';
import type { AuthOptions } from './types';

// Loaded only for Entra ID auth, so connection-string setups never pay for it at startup.
const identity = (): typeof import('@azure/identity') => require('@azure/identity');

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

export const createEmailClient = (options: ResolvedOptions): EmailClient => {
  const clientOptions: EmailClientOptions = {
    retryOptions: { maxRetries: options.maxRetries },
    userAgentOptions: { userAgentPrefix: PACKAGE_NAME },
  };
  const { auth } = options;
  if (auth.type === 'connectionString') return new EmailClient(auth.connectionString, clientOptions);
  if (auth.type === 'accessKey') {
    return new EmailClient(auth.endpoint, new AzureKeyCredential(auth.accessKey), clientOptions);
  }
  let credential: TokenCredential;
  try {
    credential = createTokenCredential(auth) as TokenCredential;
  } catch (error) {
    throw new ConfigError(`Could not set up ${auth.type} auth: ${redact((error as Error)?.message ?? error)}`);
  }
  return new EmailClient(auth.endpoint, credential, clientOptions);
};
