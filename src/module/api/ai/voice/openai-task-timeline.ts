/**
 * Times each GPT-Live delegation (a task the voice model hands to the
 * Responses backend): when it started, which tools it ran, when its answer
 * came back, and when Memento next spoke. A task whose answer sat unspoken
 * until the host said something (`hostSpokeFirst`) is the "says it is doing
 * it, then goes quiet" case.
 *
 * The phone keeps the same timeline (mobile `openai-task-timeline.ts`); keep
 * the two in step.
 */
export type TaskReport = {
  delegationId: string;
  /** Where the task started on the session's audio clock, when GPT-Live said. */
  offsetMs?: number;
  tools: string[];
  /** From the task starting to its answer; null if it never answered. */
  answeredAfterMs: number | null;
  /** From the answer to Memento's next words; null if Memento never spoke again. */
  spokeAfterMs: number | null;
  /** The host spoke between the answer and Memento's next words. */
  hostSpokeFirst: boolean;
};

type Task = {
  id: string;
  offsetMs?: number;
  startedAt: number;
  tools: string[];
  answeredAt: number | null;
  hostSpokeFirst: boolean;
};

export class TaskTimeline {
  private tasks = new Map<string, Task>();

  constructor(private readonly now: () => number = Date.now) {}

  started(id: string, offsetMs?: number) {
    if (this.tasks.has(id)) return;
    this.tasks.set(id, {
      id,
      offsetMs,
      startedAt: this.now(),
      tools: [],
      answeredAt: null,
      hostSpokeFirst: false,
    });
  }

  tool(id: string, name: string) {
    this.task(id).tools.push(name);
  }

  /** The backend's answer (a message item) is back. */
  answered(id: string) {
    const task = this.task(id);
    if (task.answeredAt === null) task.answeredAt = this.now();
  }

  /** Someone spoke. Returns the tasks Memento has now spoken after. */
  speech(role: 'user' | 'ai'): TaskReport[] {
    const done: TaskReport[] = [];
    for (const task of this.tasks.values()) {
      if (task.answeredAt === null) continue;
      if (role === 'user') {
        task.hostSpokeFirst = true;
        continue;
      }
      done.push(this.report(task, this.now() - task.answeredAt));
      this.tasks.delete(task.id);
    }
    return done;
  }

  /** The call ended: every task not yet reported. */
  flush(): TaskReport[] {
    const left = [...this.tasks.values()].map(task => this.report(task, null));
    this.tasks.clear();
    return left;
  }

  private task(id: string): Task {
    let task = this.tasks.get(id);
    if (!task) {
      this.started(id);
      task = this.tasks.get(id)!;
    }
    return task;
  }

  private report(task: Task, spokeAfterMs: number | null): TaskReport {
    return {
      delegationId: task.id,
      ...(task.offsetMs === undefined ? {} : {offsetMs: task.offsetMs}),
      tools: [...task.tools],
      answeredAfterMs:
        task.answeredAt === null ? null : task.answeredAt - task.startedAt,
      spokeAfterMs,
      hostSpokeFirst: task.hostSpokeFirst,
    };
  }
}
