import { vi } from 'vitest';

export const FAKE_KEY = 'c2VjcmV0LWtleS10aGF0LW11c3Qtbm90LWxlYWsxMjM0NTY3ODkw';
export const ENDPOINT = 'https://acs-test.unitedstates.communication.azure.com';
export const CONNECTION_STRING = `endpoint=${ENDPOINT}/;accesskey=${FAKE_KEY}`;

export interface Captured {
  constructorArgs: unknown[];
  message?: Record<string, any>;
  sendOptions?: Record<string, any>;
}

export type PollBehaviour =
  | { kind: 'success'; id?: string }
  | { kind: 'status'; status: string; error?: { code?: string; message?: string } }
  | { kind: 'throwOnBegin'; error: unknown }
  | { kind: 'throwOnPoll'; error: unknown }
  | { kind: 'hang' };

export const state: { captured: Captured[]; sends: number; behaviour: PollBehaviour } = {
  captured: [],
  sends: 0,
  behaviour: { kind: 'success' },
};

export const reset = () => {
  state.captured = [];
  state.sends = 0;
  state.behaviour = { kind: 'success' };
};

const waitForAbort = (signal?: AbortSignal) =>
  new Promise((_resolve, reject) => {
    const fail = () => {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      reject(error);
    };
    if (signal?.aborted) fail();
    signal?.addEventListener('abort', fail);
  });

export class FakeEmailClient {
  private record: Captured;

  constructor(...args: unknown[]) {
    this.record = { constructorArgs: args };
    state.captured.push(this.record);
  }

  async beginSend(message: Record<string, any>, options: Record<string, any>) {
    state.sends += 1;
    this.record.message = message;
    this.record.sendOptions = options;
    const behaviour = state.behaviour;
    if (behaviour.kind === 'throwOnBegin') throw behaviour.error;
    return {
      pollUntilDone: vi.fn(async (pollOptions?: { abortSignal?: AbortSignal }) => {
        if (behaviour.kind === 'throwOnPoll') throw behaviour.error;
        if (behaviour.kind === 'hang') return waitForAbort(pollOptions?.abortSignal);
        if (behaviour.kind === 'status') return { id: options.operationId, status: behaviour.status, error: behaviour.error };
        return { id: behaviour.id ?? options.operationId, status: 'Succeeded' };
      }),
    };
  }
}

export const lastMessage = () => state.captured[state.captured.length - 1]?.message as Record<string, any>;
