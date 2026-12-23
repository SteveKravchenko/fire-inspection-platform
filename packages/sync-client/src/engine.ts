import { SYNC_PROTOCOL, type PullResponse, type PushResponse } from '@fip/core';
import type { LocalStore, QueuedOperation } from './store';

export interface Reply {
  status: number;
  body: unknown;
}
/** How the engine reaches the server. Both throw when there is no answer at all. */
export interface Transport {
  request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Reply>;
  upload(url: string, headers: Record<string, string>, bytes: Uint8Array): Promise<{ ok: boolean; status: number }>;
}
export type SyncProblem = 'offline' | 'signed_out' | 'update_required' | 'server';
export interface SyncState {
  running: boolean;
  problem: SyncProblem | null;
  /** The server wants a newer app. Work is still sent first. */
  updateSoon: boolean;
}

class Stopped extends Error {
  constructor(readonly problem: SyncProblem) {
    super(problem);
  }
}
/** Small enough that a busy server answers before the phone gives up, so every answer is progress. */
const BATCH = 40;
/** After this many server errors on the same operation it is set aside, so it cannot hold up the work behind it. */
const MAX_ATTEMPTS = 3;

/**
 * Sends the queue in order, then the photos, then fetches what changed. Stopping at any point is safe: an operation
 * leaves the queue only after the server named it in an answer, and the server applies each operation ID once.
 */
export class SyncEngine {
  state: SyncState = { running: false, problem: null, updateSoon: false };
  private current: Promise<SyncState> | null = null;
  private again = false;
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly store: LocalStore,
    private readonly transport: Transport,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private set(next: Partial<SyncState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  /** One sync at a time. A call during a sync asks for one more round, because its work may have just missed it. */
  sync(): Promise<SyncState> {
    if (this.current) {
      this.again = true;
      return this.current;
    }
    this.current = this.run().finally(() => (this.current = null));
    return this.current;
  }
  private async run(): Promise<SyncState> {
    this.set({ running: true });
    let problem: SyncProblem | null = null;
    try {
      do {
        this.again = false;
        await this.push();
        const uploadsFailed = await this.uploadFiles();
        await this.pull();
        if (uploadsFailed) problem = 'server';
      } while (this.again);
    } catch (error) {
      problem = error instanceof Stopped ? error.problem : 'server';
      if (!(error instanceof Stopped)) console.warn('Sync failed', error);
    }
    this.set({ running: false, problem });
    return this.state;
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Reply> {
    let reply: Reply;
    try {
      reply = await this.transport.request(method, path, body);
    } catch {
      throw new Stopped('offline');
    }
    if (reply.status === 401) throw new Stopped('signed_out');
    if (reply.status === 426) throw new Stopped('update_required');
    if (reply.status === 429 || reply.status === 503) throw new Stopped('server');
    return reply;
  }

  private async push(): Promise<void> {
    const deviceId = await this.store.deviceId();
    let size = BATCH;
    for (;;) {
      const batch = await this.store.queue('waiting', size);
      if (batch.length === 0) return;
      const reply = await this.call('POST', '/sync/push', {
        protocol: SYNC_PROTOCOL,
        deviceId,
        sentAt: new Date().toISOString(),
        operations: batch.map(({ opId, type, deviceTime, payload }) => ({ opId, type, deviceTime, payload })),
      });
      if (reply.status !== 200) {
        if (batch.length > 1) size = 1;
        else await this.setAside(batch[0]!);
        continue;
      }
      const { results } = reply.body as PushResponse;
      const mine = new Set(batch.map((op) => op.opId));
      const done = results.filter((result) => mine.has(result.opId));
      // An answer that names none of them would otherwise be asked for again without end.
      if (done.length === 0) throw new Stopped('server');
      await this.store.markApplied(done.filter((result) => result.status !== 'rejected').map((result) => result.opId));
      for (const result of done)
        if (result.status === 'rejected') await this.store.markRejected(result.opId, result.code, result.reason);
      size = BATCH;
    }
  }
  private async setAside(op: QueuedOperation) {
    if ((await this.store.countAttempt(op.opId)) < MAX_ATTEMPTS) throw new Stopped('server');
    await this.store.markRejected(
      op.opId,
      'server_error',
      'The server could not save this. It stays on the phone. Try again later.',
    );
  }

  /** One file that fails does not stop the others. Every file is tried again at the next sync. */
  private async uploadFiles(): Promise<boolean> {
    let failed = false;
    for (const file of await this.store.files()) {
      const bytes = await this.store.fileBytes(file.id);
      if (!bytes) continue;
      const fail = async (step: string, status: number) => {
        failed = true;
        await this.store.fileFailed(file.id, `${step}: ${status}`);
      };
      const target = await this.call('POST', '/files/presign', {
        fileId: file.id,
        kind: file.kind,
        contentType: file.contentType,
        sizeBytes: bytes.length,
      });
      if (target.status >= 300) {
        await fail('presign', target.status);
        continue;
      }
      const answer = target.body as { status: string; url: string; headers: Record<string, string> };
      if (answer.status !== 'uploaded') {
        let put: { ok: boolean; status: number };
        try {
          put = await this.transport.upload(answer.url, answer.headers, bytes);
        } catch {
          throw new Stopped('offline');
        }
        if (!put.ok) {
          await fail('upload', put.status);
          continue;
        }
        const done = await this.call('POST', `/files/${file.id}/complete`);
        if (done.status >= 300) {
          await fail('complete', done.status);
          continue;
        }
      }
      await this.store.fileSent(file.id);
    }
    return failed;
  }

  private async pull(): Promise<void> {
    const [deviceId, cursor] = [await this.store.deviceId(), await this.store.cursor()];
    const query = `deviceId=${deviceId}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const reply = await this.call('GET', `/sync/pull?${query}`);
    if (reply.status !== 200) throw new Stopped('server');
    const pull = reply.body as PullResponse;
    await this.store.merge(pull);
    this.set({ updateSoon: pull.minimumProtocol > SYNC_PROTOCOL });
  }
}
