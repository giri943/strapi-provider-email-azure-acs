import { randomUUID } from 'node:crypto';
import type { EmailClient } from '@azure/communication-email';
import { createClientParts, createEmailClient, describeCapabilities, verifyConnection } from './client';
import { resolveOptions, resolveSettings, type ResolvedOptions } from './config';
import { EmailError, redact } from './errors';
import { buildMessage } from './message';
import type { EmailProvider, ProviderOptions, ProviderSettings, SendOptions, SendResult } from './types';

export type {
  AddressInput,
  AttachmentInput,
  AuthOptions,
  AuthType,
  EmailAddress,
  EmailProvider,
  ProviderCapabilities,
  ProviderOptions,
  ProviderSettings,
  SendOptions,
  SendResult,
} from './types';
export { ConfigError, EmailError, type EmailErrorCode, type EmailErrorDetails } from './errors';

interface AzureErrorLike {
  name?: string;
  message?: string;
  statusCode?: number;
  code?: string;
}

const isAbort = (error: AzureErrorLike, signal: AbortSignal) =>
  signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError';

/** Re-throws any failure as an EmailError without the Azure error object, which holds the signed request. */
const toEmailError = (error: unknown, signal: AbortSignal, operationId: string, options: ResolvedOptions): EmailError => {
  if (error instanceof EmailError) return error;
  const azure = (error ?? {}) as AzureErrorLike;
  if (isAbort(azure, signal)) {
    return new EmailError(
      'TIMEOUT',
      `No answer from ACS within ${options.sendTimeoutMs} ms. The message may still be delivered; check operation ${operationId} in ACS.`,
      { operationId }
    );
  }
  const statusCode = typeof azure.statusCode === 'number' ? azure.statusCode : undefined;
  const azureCode = typeof azure.code === 'string' ? redact(azure.code).slice(0, 100) : undefined;
  return new EmailError('SEND_FAILED', `Sending through ACS failed: ${azure.message ?? String(error)}`, {
    statusCode,
    azureCode,
    operationId,
  });
};

const send = async (
  client: EmailClient,
  options: ResolvedOptions,
  input: SendOptions,
  build: (input: SendOptions) => ReturnType<typeof buildMessage>
): Promise<SendResult> => {
  const message = build(input);
  // Our own id, so a timed-out send can still be traced in ACS.
  const operationId = randomUUID();
  const abortSignal = AbortSignal.timeout(options.sendTimeoutMs);
  try {
    const poller = await client.beginSend(message, {
      operationId,
      abortSignal,
      updateIntervalInMs: options.pollIntervalMs,
    });
    if (!options.waitUntilDone) return { messageId: operationId, status: 'Running' };

    const result = await poller.pollUntilDone({ abortSignal });
    if (result.status !== 'Succeeded') {
      throw new EmailError('SEND_FAILED', `ACS reported ${result.status}: ${result.error?.message ?? 'no detail'}`, {
        azureCode: result.error?.code,
        operationId,
      });
    }
    return { messageId: result.id || operationId, status: result.status };
  } catch (error) {
    throw toEmailError(error, abortSignal, operationId, options);
  }
};

/**
 * Called once by Strapi's email plugin at startup with `providerOptions` and `settings`
 * from `config/plugins`. Throws ConfigError when they are wrong, so a bad config stops the boot.
 */
export const init = (providerOptions: ProviderOptions, settings: ProviderSettings): EmailProvider => {
  const options = resolveOptions(providerOptions);
  const resolvedSettings = resolveSettings(settings, options);
  const parts = createClientParts(options.auth);
  const client = createEmailClient(parts, options);
  const build = (input: SendOptions) => buildMessage(input, options, resolvedSettings);

  return {
    send: (input: SendOptions) => send(client, options, input, build),
    verify: () => verifyConnection(parts),
    getCapabilities: () => describeCapabilities(parts, options.auth),
  };
};
