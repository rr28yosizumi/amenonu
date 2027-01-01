import type { GroundJob, GroundResult } from "./ground-plan.js";
type Answer = GroundResult & { id: number; error?: string };
type Reply = (data: Answer) => void;
const pools = new Map<string, Pool>();
class Pool {
  worker = new Worker(new URL("./ground-worker.js", import.meta.url), {
    type: "module",
  });
  refs = 0;
  next = 0;
  jobs = new Map<number, { reply: Reply; fail: (m: string) => void }>();
  constructor(readonly archive: string) {
    this.worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      if (!job) {
        data.images?.flat().forEach((i) => i.close());
        return;
      }
      if (data.error) job.fail(data.error);
      else
        try {
          job.reply(data);
        } catch (e) {
          data.images.flat().forEach((i) => i.close());
          job.fail(String(e));
        }
    };
    this.worker.onmessageerror = this.worker.onerror = () => {
      pools.delete(archive);
      for (const job of [...this.jobs.values()])
        job.fail("Ground worker unavailable");
      this.jobs.clear();
    };
  }
}
export function leaseGround(archive: string) {
  const pool = pools.get(archive) ?? new Pool(archive);
  pools.set(archive, pool);
  pool.refs++;
  let id = 0,
    closed = false;
  return {
    get users() {
      return pool.refs;
    },
    submit(job: GroundJob, reply: Reply, fail: (m: string) => void) {
      if (closed || pool.jobs.has(id)) throw Error("Invalid ground lease");
      id = ++pool.next;
      pool.jobs.set(id, { reply, fail });
      pool.worker.postMessage({ ...job, id });
    },
    release() {
      if (closed) return;
      closed = true;
      pool.jobs.delete(id);
      if (--pool.refs === 0) {
        if (pools.get(archive) === pool) pools.delete(archive);
        pool.worker.terminate();
      }
    },
  };
}
