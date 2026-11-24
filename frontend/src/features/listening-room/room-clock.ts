export function createRoomClock(now: () => number) {
  let offset = 0;
  let calibrated = false;

  return {
    prime(serverTimeMs: number) {
      if (!calibrated) offset = serverTimeMs - now();
    },
    serverNow: () => now() + offset,
    at: (observedAt: number) => observedAt + offset,
    async calibrate(
      tick: () => Promise<number>,
      active: () => boolean,
      fail: (error: unknown) => boolean,
    ) {
      let best: { elapsed: number; offset: number } | undefined;
      // 取耗时最短的往返样本，减少排队时间对估算的影响。
      for (let sample = 0; sample < 3 && active(); sample++) {
        const start = now();
        try {
          const timestamp = await tick();
          const elapsed = now() - start;
          if (elapsed >= 0 && (!best || elapsed < best.elapsed))
            best = { elapsed, offset: timestamp - start - elapsed / 2 };
        } catch (error) {
          if (!fail(error)) return;
        }
      }
      if (best && active()) {
        offset = best.offset;
        calibrated = true;
      }
    },
  };
}
