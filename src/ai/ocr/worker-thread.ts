import { Worker } from 'node:worker_threads';

/**
 * A worker thread for CPU-bound work on files, started at the first request and restarted when it
 * stops or a request takes too long. Requests are messages with an id and the bytes of a file; the
 * worker answers `{ id, ok, result | error }`.
 */

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

type WorkerReply =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export class WorkerThread {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly name: string,
    private readonly timeoutMs: number,
    /** Plain CommonJS source, and the paths of its modules as resolved by the main thread. */
    private readonly load: () => { source: string; data: Record<string, unknown> },
  ) {}

  async terminate(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    this.failAll(new Error(`${this.name} worker terminated`));
    await worker?.terminate();
  }

  request(message: Record<string, unknown>, content: Buffer): Promise<unknown> {
    const worker = this.getWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failAll(new Error(`${this.name} processing timed out`));
        void this.terminate();
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      // A copy, transferred: the caller keeps its buffer (it is also stored as the attachment).
      const data = new Uint8Array(content).buffer;
      worker.postMessage({ ...message, id, data }, [data]);
    });
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const { source, data } = this.load();
    const worker = new Worker(source, { eval: true, workerData: data });
    worker.on('message', (reply: WorkerReply) => this.settle(reply));
    worker.on('error', (err: unknown) => {
      this.failAll(err instanceof Error ? err : new Error(String(err)));
      if (this.worker === worker) this.worker = null;
    });
    worker.on('exit', () => {
      if (this.worker === worker) this.worker = null;
      this.failAll(new Error(`${this.name} worker exited`));
    });
    // An idle worker must not keep the process alive (shutdown, tests).
    worker.unref();
    this.worker = worker;
    return worker;
  }

  private settle(reply: WorkerReply): void {
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    this.pending.delete(reply.id);
    clearTimeout(pending.timer);
    if (reply.ok) {
      pending.resolve(reply.result);
    } else {
      pending.reject(new Error(reply.error));
    }
  }

  private failAll(err: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pending.delete(id);
    }
  }
}
