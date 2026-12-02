export type LiveTurnRole = 'user' | 'ai';

export type ClosedTurn = {
  index: number;
  role: LiveTurnRole;
  text: string;
};

export type LiveTranscriptDelta = {
  role: LiveTurnRole;
  delta: string;
  startMs: number;
  endMs: number;
};

type OpenTurn = {role: LiveTurnRole; text: string; lastEndMs: number};

/**
 * Builds conversation turns from streamed transcript deltas. A turn closes when
 * the speaker changes or when the same speaker pauses for at least gapMs.
 * Deltas carry their own spacing, so they are joined as received.
 */
export class LiveTurnBuilder {
  private nextTurnIndex: number;
  private readonly gapMs: number;
  private open: OpenTurn | null = null;

  constructor(o: {startIndex: number; gapMs: number}) {
    this.nextTurnIndex = o.startIndex;
    this.gapMs = o.gapMs;
  }

  get nextIndex(): number {
    return this.nextTurnIndex;
  }

  push(e: LiveTranscriptDelta): ClosedTurn[] {
    const closed: ClosedTurn[] = [];
    const open = this.open;
    if (
      open &&
      (open.role !== e.role || e.startMs - open.lastEndMs >= this.gapMs)
    ) {
      closed.push(...this.close());
    }
    if (this.open) {
      this.open.text += e.delta;
      this.open.lastEndMs = e.endMs;
    } else {
      this.open = {role: e.role, text: e.delta, lastEndMs: e.endMs};
    }
    return closed;
  }

  flush(): ClosedTurn[] {
    return this.close();
  }

  private close(): ClosedTurn[] {
    const open = this.open;
    this.open = null;
    if (!open) return [];
    const text = open.text.trim();
    if (!text) return [];
    return [{index: this.nextTurnIndex++, role: open.role, text}];
  }
}
