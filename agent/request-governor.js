const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryable(error) {
  const status = Number(error?.status || error?.statusCode || error?.cause?.status || 0);
  if ([408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  const code = String(error?.code || error?.cause?.code || "").toUpperCase();
  return ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"].includes(code);
}

/** Process-wide FIFO concurrency/rate governor. Queue waiters are bounded. */
export class RequestGovernor {
  constructor({ concurrency = 2, minIntervalMs = 500, maxQueue = 30, maxRetries = 2, baseBackoffMs = 700, jitter = Math.random, now = Date.now, logger = console } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.minIntervalMs = Math.max(0, minIntervalMs);
    this.maxQueue = Math.max(1, maxQueue);
    this.maxRetries = Math.max(0, maxRetries);
    this.baseBackoffMs = Math.max(50, baseBackoffMs);
    this.jitter = jitter; this.now = now; this.logger = logger;
    this.active = 0; this.lastStart = 0; this.queue = [];
    this.stats = { accepted: 0, rejected: 0, completed: 0, failed: 0, retried: 0 };
  }

  async run(task, { priority = 5, label = "ai-request", retries = this.maxRetries } = {}) {
    if (this.queue.length >= this.maxQueue) {
      this.stats.rejected += 1;
      const error = new Error("AI request queue is full; retry shortly."); error.code = "AI_QUEUE_FULL"; throw error;
    }
    this.stats.accepted += 1;
    return new Promise((resolve, reject) => {
      this.queue.push({ task, priority, seq: this.stats.accepted, label, retries, resolve, reject });
      this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.#drain();
    });
  }

  async #drain() {
    while (this.active < this.concurrency && this.queue.length) {
      const item = this.queue.shift(); this.active += 1;
      (async () => {
        try {
          const wait = Math.max(0, this.minIntervalMs - (this.now() - this.lastStart));
          if (wait) await sleep(wait);
          this.lastStart = this.now();
          let result;
          for (let attempt = 0; ; attempt += 1) {
            try { result = await item.task(); break; }
            catch (error) {
              if (!retryable(error) || attempt >= item.retries) throw error;
              this.stats.retried += 1;
              const exponential = Math.min(15_000, this.baseBackoffMs * (2 ** attempt));
              await sleep(exponential + Math.floor(this.jitter() * exponential * 0.25));
            }
          }
          this.stats.completed += 1; item.resolve(result);
        } catch (error) { this.stats.failed += 1; item.reject(error); }
        finally { this.active -= 1; this.#drain(); }
      })();
    }
  }

  snapshot() { return { ...this.stats, active: this.active, queued: this.queue.length, concurrency: this.concurrency, minIntervalMs: this.minIntervalMs }; }
}

export const sharedRequestGovernor = new RequestGovernor({
  concurrency: Number(process.env.AI_MAX_CONCURRENT_REQUESTS) || 2,
  minIntervalMs: Number(process.env.AI_MIN_REQUEST_INTERVAL_MS) || 500,
  maxQueue: Number(process.env.AI_MAX_QUEUE) || 30,
  maxRetries: Number(process.env.AI_MAX_RETRIES) || 2,
});
