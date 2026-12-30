/**
 * V2: the messages of one chat are handled one after the other, in order; different chats go
 * together, at most `maxTogether` at a time. So a photo being read keeps waiting only who sent it.
 */
export class ChatQueues {
  private readonly waiting = new Map<number, Array<() => Promise<void>>>();
  /** Chats with something to do and nobody on it, the first to ask first. */
  private readonly ready: number[] = [];
  private running = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(private readonly maxTogether: number) {}

  add(chat: number, job: () => Promise<void>): void {
    const queue = this.waiting.get(chat);
    if (queue) {
      // The chat is already in line, or at work: this one comes after.
      queue.push(job);
      return;
    }
    this.waiting.set(chat, [job]);
    this.ready.push(chat);
    this.startNext();
  }

  /** Resolves when nothing is left to do. */
  idle(): Promise<void> {
    if (this.waiting.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private startNext(): void {
    while (this.running < this.maxTogether) {
      const chat = this.ready.shift();
      if (chat === undefined) return;
      const job = this.waiting.get(chat)?.shift();
      if (!job) continue;
      this.running++;
      void job()
        .catch(() => undefined)
        .then(() => this.finished(chat));
    }
  }

  private finished(chat: number): void {
    this.running--;
    // Back at the end of the line: who writes a lot does not keep the others out.
    if (this.waiting.get(chat)?.length) this.ready.push(chat);
    else this.waiting.delete(chat);
    this.startNext();
    if (this.waiting.size === 0) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }
}
