import type { RoomPlayback, RoomPlaybackInput } from './protocol.ts';

type Channel = {
  write(playback: RoomPlayback): Promise<unknown>;
  broadcast(frame: string): void;
  fail(error: unknown): boolean;
  retry(action: () => void): void;
};

type Binding = Channel & { running: boolean; waiting: boolean };

function samePlayback(a: RoomPlayback, b: RoomPlayback | null) {
  return (
    b !== null &&
    a.version === b.version &&
    a.anchorTimeMs === b.anchorTimeMs &&
    a.positionMs === b.positionMs &&
    a.playing === b.playing &&
    a.track?.source === b.track?.source &&
    a.track?.sourceId === b.track?.sourceId
  );
}

export function createRoomPublisher(serverTime: (observedAt: number) => number) {
  let binding: Binding | undefined;
  let version = 0;
  let latest: RoomPlayback | null = null;
  let backup: RoomPlayback | null = null;
  let unsent: { input: RoomPlaybackInput; observedAt: number } | undefined;

  function frame() {
    return JSON.stringify({ type: 'playback', playback: latest });
  }

  async function save(current: Binding) {
    const snapshot = backup;
    if (!snapshot || binding !== current || current.running || current.waiting) return;
    current.running = true;
    try {
      await current.write(snapshot);
      if (binding === current && backup === snapshot) backup = null;
    } catch (error) {
      if (binding === current && current.fail(error)) {
        current.waiting = true;
        current.retry(() => {
          current.waiting = false;
          void save(current);
        });
      }
    } finally {
      current.running = false;
      if (binding === current && backup && !current.waiting) void save(current);
    }
  }

  function flush() {
    const current = binding;
    if (!current) return;
    if (unsent) {
      const { input, observedAt } = unsent;
      unsent = undefined;
      latest = {
        track: input.track ? { source: input.track.source, sourceId: input.track.sourceId } : null,
        playing: !!input.track && input.playing,
        positionMs: input.track ? Math.max(0, Math.round(input.positionMs)) : 0,
        anchorTimeMs: Math.max(1, Math.round(serverTime(observedAt))),
        version: ++version,
      };
      backup = latest;
      current.broadcast(frame());
    }
    void save(current);
  }

  return {
    frame,
    bind(channel: Channel, playback: RoomPlayback | null) {
      version = Math.max(version, playback?.version ?? 0);
      if (backup && samePlayback(backup, playback)) backup = null;
      if (backup && backup.version <= (playback?.version ?? 0))
        backup = { ...backup, version: ++version };
      latest = backup ?? playback;
      binding = { ...channel, running: false, waiting: false };
    },
    unbind() {
      binding = undefined;
    },
    publish(input: RoomPlaybackInput, observedAt: number) {
      unsent = { input, observedAt };
      flush();
    },
    flush,
  };
}
