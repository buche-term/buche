// The workers. Instances are assigned to workers; every message to an
// instance is a job, run by its worker in order, which says when it's done.
//
// - A job that takes longer than `hangMs`: its worker is killed (a worker
//   can be stopped, a compartment can't), and its instances start over on
//   others. The instance whose job hung gets a strike, and a worker of its
//   own; at `maxStrikes`, it is stopped (the host shows it as such).
// - An instance whose jobs are slow (on average, over `slowMs`) moves to a
//   worker of its own, so that the shared ones keep running the quick ones
//   smoothly.

import type { FromWorker, ToWorker } from "../core/protocol.ts";

type Job = DistributiveOmit<ToWorker, "job">;
/** What a moving instance's old worker hands over (see `handoff`). */
export type Handoff = { ephemeral: [string, unknown][]; handlers: [string, string[]][] };
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

interface W {
    n: number;
    worker: Worker;
    /** A worker of its own, for one slow instance. */
    dedicated: boolean;
    insts: Set<string>;
    /** Jobs sent, not done (the first one is running). */
    queue: { job: number; inst: string; t: number; type: string }[];
}

interface Stats {
    /** Moving average of its jobs' durations (ms). */
    avg: number;
    jobs: number;
    strikes: number;
    /** Moving average of the time its renders take to draw (ms, on the page). */
    draw: number;
    renders: number;
}

export interface PoolOptions {
    source: string;
    size?: number;
    hangMs?: number;
    slowMs?: number;
    maxStrikes?: number;
    /** A message from an instance's worker (not "done": the pool keeps those). */
    message(msg: FromWorker): void;
    /** An instance must start over (on a new worker): send it `init` again (with the ephemeral
     *  state its old worker handed over, if it moved). */
    restart(inst: string, handoff?: Handoff): void;
    /** An instance hung too often: it is stopped. */
    stopped(inst: string, why: string): void;
}

export interface PoolStats {
    workers: { n: number; dedicated: boolean; insts: string[]; pending: number }[];
    instances: Record<string, Stats & { worker: number | null }>;
    killed: number;
}

export class Pool {
    private opts: Required<Omit<PoolOptions, "message" | "restart" | "stopped">> & PoolOptions;
    private url: string;
    private workers: W[] = [];
    private where = new Map<string, W>();
    private stats = new Map<string, Stats>();
    private stoppedInsts = new Set<string>();
    /** Instances moving to another worker: jobs for them wait until their old worker has
     *  handed their ephemeral state over (then they start on the new one). */
    private moving = new Map<string, { from: W; jobs: Job[] }>();
    private nextJob = 1;
    private nextWorker = 1;
    private killed = 0;
    private watchdog: ReturnType<typeof setInterval>;

    constructor(opts: PoolOptions) {
        this.opts = { size: 2, hangMs: 2000, slowMs: 50, maxStrikes: 3, ...opts };
        this.url = URL.createObjectURL(new Blob([opts.source], { type: "text/javascript" }));
        for (let i = 0; i < this.opts.size; i++) {
            this.workers.push(this.spawn(false));
        }
        this.watchdog = setInterval(() => this.check(), Math.min(250, this.opts.hangMs / 4));
    }

    private spawn(dedicated: boolean): W {
        const w: W = { n: this.nextWorker++, worker: new Worker(this.url), dedicated, insts: new Set(), queue: [] };
        w.worker.onmessage = (e: MessageEvent<FromWorker>) => this.receive(w, e.data);
        w.worker.onerror = (e) => {
            e.preventDefault();
            this.kill(w, w.queue[0]?.inst, `worker error: ${e.message}`);
        };
        return w;
    }

    /** A moving instance starts on its new worker (with what its old one handed over). */
    private arrived(inst: string, handoff?: Handoff): void {
        const moving = this.moving.get(inst);
        if (!moving) {
            return;
        }
        this.moving.delete(inst);
        this.opts.restart(inst, handoff);
        for (const job of moving.jobs) {
            this.send(inst, job);
        }
    }

    private receive(w: W, msg: FromWorker): void {
        if (msg.type === "handoff") {
            this.arrived(msg.inst, { ephemeral: msg.ephemeral, handlers: msg.handlers });
            return;
        }
        if (msg.type === "done") {
            const i = w.queue.findIndex((q) => q.job === msg.job);
            if (i < 0) {
                return;
            }
            const done = w.queue.splice(0, i + 1).at(-1)!;
            // (Bookkeeping doesn't count: an acknowledgement only when it set
            // off a render that waited for it.)
            if (done.type === "drop" || done.type === "limit" || ((done.type === "drawn" || done.type === "timer") && msg.ms < 1)) {
                return;
            }
            this.measure(done.inst, msg.ms);
            return;
        }
        // (From a worker the instance has left: stale.)
        if ("inst" in msg && this.where.get(msg.inst) !== w) {
            return;
        }
        this.opts.message(msg);
    }

    private measure(inst: string, ms: number): void {
        const s = this.stats.get(inst);
        if (!s) {
            return;
        }
        s.jobs++;
        s.avg = s.jobs === 1 ? ms : s.avg * 0.7 + ms * 0.3;
        const w = this.where.get(inst);
        if (w && !w.dedicated && s.jobs >= 3 && s.avg > this.opts.slowMs) {
            this.move(inst, this.spawn(true));
        }
    }

    /** What drawing an instance's render cost the page (charged to it). */
    drew(inst: string, ms: number): void {
        const s = this.stats.get(inst);
        if (s) {
            s.renders++;
            s.draw = s.renders === 1 ? ms : s.draw * 0.7 + ms * 0.3;
        }
    }

    /** Put an instance on a worker (the least busy shared one, by default). */
    assign(inst: string): void {
        if (this.where.has(inst) || this.stoppedInsts.has(inst)) {
            return;
        }
        this.stats.set(inst, this.stats.get(inst) ?? { avg: 0, jobs: 0, strikes: 0, draw: 0, renders: 0 });
        const shared = this.workers.filter((w) => !w.dedicated);
        const w = shared.reduce((a, b) => (load(b, this.stats) < load(a, this.stats) ? b : a));
        w.insts.add(inst);
        this.where.set(inst, w);
    }

    send(inst: string, job: Job): void {
        const w = this.where.get(inst);
        if (!w) {
            return;
        }
        const moving = this.moving.get(inst);
        if (moving) {
            moving.jobs.push(job);
            return;
        }
        const n = this.nextJob++;
        w.queue.push({ job: n, inst, t: performance.now(), type: job.type });
        w.worker.postMessage({ ...job, job: n } as ToWorker);
    }

    /** An instance is gone. */
    drop(inst: string): void {
        const w = this.where.get(inst);
        if (w) {
            this.send(inst, { type: "drop", inst });
            w.insts.delete(inst);
            this.where.delete(inst);
            this.retire(w);
        }
        this.stats.delete(inst);
        this.stoppedInsts.delete(inst);
    }

    private move(inst: string, to: W): void {
        const from = this.where.get(inst);
        if (to.dedicated && !this.workers.includes(to)) {
            this.workers.push(to);
        }
        if (from) {
            // (Its old worker hands its ephemeral state over: it starts on the new one with it.)
            this.send(inst, { type: "handoff", inst });
            this.moving.set(inst, { from, jobs: [] });
            from.insts.delete(inst);
            to.insts.add(inst);
            this.where.set(inst, to);
            this.retireLater(from);
            return;
        }
        to.insts.add(inst);
        this.where.set(inst, to);
        this.opts.restart(inst);
    }

    /** A dedicated worker left empty goes once its jobs are done (a handoff among them). */
    private retireLater(w: W): void {
        if (!w.dedicated || w.insts.size) {
            return;
        }
        const check = () => {
            if (w.insts.size) return;
            if (w.queue.length) setTimeout(check, 50);
            else this.retire(w);
        };
        check();
    }

    /** A dedicated worker with nothing left on it goes. */
    private retire(w: W): void {
        if (w.dedicated && w.insts.size === 0) {
            w.worker.terminate();
            this.workers = this.workers.filter((x) => x !== w);
        }
    }

    private check(): void {
        const now = performance.now();
        for (const w of [...this.workers]) {
            const head = w.queue[0];
            if (head && now - head.t > this.opts.hangMs) {
                this.kill(w, head.inst, `no answer for ${Math.round(now - head.t)} ms`);
            }
        }
    }

    /** Kill a worker; its instances start over elsewhere, the culprit apart. */
    private kill(w: W, culprit: string | undefined, why: string): void {
        w.worker.terminate();
        // (Instances leaving it start afresh: their ephemeral state went with it.)
        for (const [inst, m] of [...this.moving]) {
            if (m.from === w) this.arrived(inst);
        }
        this.killed++;
        this.workers = this.workers.filter((x) => x !== w);
        if (!w.dedicated) {
            this.workers.push(this.spawn(false));
        }
        const insts = [...w.insts];
        for (const inst of insts) {
            this.where.delete(inst);
        }
        for (const inst of insts) {
            if (inst === culprit) {
                const s = this.stats.get(inst)!;
                s.strikes++;
                if (s.strikes >= this.opts.maxStrikes) {
                    this.stoppedInsts.add(inst);
                    this.opts.stopped(inst, `${why}; stopped after ${s.strikes} times`);
                    continue;
                }
                this.move(inst, this.spawn(true));
            } else {
                this.assign(inst);
                this.opts.restart(inst);
            }
        }
    }

    /** Everything again from nothing (a repaint): drop every instance. */
    clear(): void {
        for (const inst of [...this.where.keys()]) {
            this.drop(inst);
        }
        this.stats.clear();
        this.stoppedInsts.clear();
    }

    /** Whether no job is waiting for its worker (nor an instance for its move). */
    idle(): boolean {
        return this.moving.size === 0 && this.workers.every((w) => w.queue.length === 0);
    }

    snapshot(): PoolStats {
        return {
            workers: this.workers.map((w) => ({ n: w.n, dedicated: w.dedicated, insts: [...w.insts], pending: w.queue.length })),
            instances: Object.fromEntries(
                [...this.stats].map(([inst, s]) => [inst, { ...s, worker: this.where.get(inst)?.n ?? null }]),
            ),
            killed: this.killed,
        };
    }

    dispose(): void {
        clearInterval(this.watchdog);
        for (const w of this.workers) {
            w.worker.terminate();
        }
        URL.revokeObjectURL(this.url);
    }
}

function load(w: W, stats: Map<string, Stats>): number {
    let sum = 0;
    for (const inst of w.insts) {
        sum += 1 + (stats.get(inst)?.avg ?? 0);
    }
    return sum;
}
