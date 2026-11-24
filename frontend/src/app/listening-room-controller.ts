import type { MusicItem } from '../shared/music.ts';
import type { PlayerController, PlayerState } from '../features/player/player-core.ts';
import { MusicQueue } from '../features/queue/model.ts';
import type { RoomInviteLink } from '../features/listening-room/invite.ts';
import type { RoomPlayback, RoomSnapshot } from '../features/listening-room/protocol.ts';
import {
  createListeningRoomClient,
  type ListeningRoomClient,
} from '../features/listening-room/room-client.ts';
import { connectListeningRoom } from '../features/listening-room/room-connection.ts';
import {
  initialRoomView,
  type ListeningRoomView,
  type RoomInvite,
} from '../features/listening-room/room-view.ts';
import {
  clearRoomQueue,
  isRoomTrack,
  loadRoomTrack,
  restoreRoomQueue,
  roomPosition,
  saveRoomQueue,
  toRoomPlayback,
} from '../features/listening-room/room-playback.ts';

type Connection = ReturnType<typeof connectListeningRoom>;
type BeginMode = 'create' | 'join' | 'restore';
type ActiveRoom = {
  id: string;
  mode: BeginMode;
  connection?: Connection;
  work?: AbortController;
  latest?: RoomPlayback | null;
  cachedTrack?: MusicItem;
};

const closedNotices: Record<string, string> = {
  'connection-replaced': '房间已在另一个标签页打开',
  'member-left': '已退出房间',
  'room-ended': '房间已结束',
  'server-shutdown': '房间服务已关闭',
  'access-revoked': '房间访问已失效，请重新登录',
};

export function createRoomController({
  player,
  personalQueue,
  onChange,
  client = createListeningRoomClient(),
  connect = connectListeningRoom,
  resolveTrack = loadRoomTrack,
}: {
  player: PlayerController;
  personalQueue: MusicQueue;
  onChange(view: ListeningRoomView): void;
  client?: ListeningRoomClient;
  connect?: typeof connectListeningRoom;
  resolveTrack?: typeof loadRoomTrack;
}) {
  const lifetime = new AbortController();
  let view = initialRoomView;
  let active: ActiveRoom | undefined;
  let intent = 0;

  function update(patch: Partial<ListeningRoomView>) {
    view = { ...view, ...patch };
    if (!lifetime.signal.aborted) onChange(view);
  }

  function closeRoom(notice = '', preserveQueue = false) {
    const entry = active;
    active = undefined;
    entry?.work?.abort();
    entry?.connection?.close();
    player.leaveRoom();
    if (entry && !preserveQueue) clearRoomQueue(entry.id);
    update({ ...initialRoomView, busy: view.busy, notice });
  }

  function publish(entry: ActiveRoom, state: PlayerState) {
    if (active !== entry) return;
    entry.work?.abort();
    entry.connection?.publish(toRoomPlayback(state));
  }

  async function apply(entry: ActiveRoom, snapshot: RoomPlayback | null) {
    entry.work?.abort();
    const work = new AbortController();
    entry.work = work;
    const current = () => active === entry && !work.signal.aborted && !lifetime.signal.aborted;
    const reference = snapshot?.track;
    // 新曲或暂停先停止旧音频，迟到的取址和播放承诺由控制器代次拦截。
    if (!snapshot?.playing || (reference && !isRoomTrack(player.get().track, reference))) {
      player.pauseRoomPlayback();
    }
    try {
      if (!snapshot || !reference) {
        await player.applyRoomPlayback(null, false, () => 0);
        if (current()) update({ audioIssue: null });
        return;
      }
      const cache = entry.cachedTrack;
      const existing = player.get().track;
      const queued = player.roomQueue()?.items.find((item) => isRoomTrack(item, reference));
      const known = [queued, cache, existing].find((item) => isRoomTrack(item, reference));
      const track = known ?? (await resolveTrack(reference, work.signal));
      if (!current()) return;
      if (!track) throw new Error('房间歌曲暂时不可用');
      entry.cachedTrack = track;
      await player.applyRoomPlayback(track, snapshot.playing, () =>
        roomPosition(snapshot, entry.connection?.serverNow() ?? Date.now()),
      );
      if (current()) update({ audioIssue: null });
    } catch (error) {
      if (current())
        update({
          audioIssue:
            error instanceof Error && error.name === 'NotAllowedError' ? 'blocked' : 'track',
        });
    } finally {
      if (entry.work === work) entry.work = undefined;
    }
  }

  function enterHost(entry: ActiveRoom) {
    const queue = new MusicQueue();
    queue.restore(entry.mode === 'create' ? personalQueue.items : restoreRoomQueue(entry.id));
    saveRoomQueue(entry.id, queue.items);
    player.enterRoom({
      role: 'host',
      queue,
      onPlayback: (state) => publish(entry, state),
      onQueueChange: (tracks) => saveRoomQueue(entry.id, tracks),
    });
  }

  function begin(room: RoomSnapshot, mode: BeginMode, invite: RoomInvite | null = null) {
    if (lifetime.signal.aborted || active?.id === room.id) return;
    if (active) closeRoom();
    const entry: ActiveRoom = { id: room.id, mode };
    active = entry;
    if (mode === 'create') enterHost(entry);
    update({ room, isHost: mode === 'create' ? true : null, invite, status: 'connecting' });
    entry.connection = connect({
      client,
      room,
      onState(state) {
        if (active !== entry) return;
        if (state.isHost !== null && !player.roomRole()) {
          if (state.isHost) enterHost(entry);
          else player.enterRoom({ role: 'member' });
        }
        update(state);
      },
      onPlayback(snapshot) {
        if (active !== entry) return;
        if (view.isHost && mode === 'create') {
          publish(entry, player.get());
          return;
        }
        entry.latest = snapshot;
        void apply(entry, snapshot);
      },
      onClosed(reason) {
        if (active === entry) closeRoom(closedNotices[reason] ?? '房间连接已关闭');
      },
      onError(error) {
        if (active === entry)
          update({ notice: error instanceof Error ? error.message : '房间连接暂时不可用' });
      },
    });
  }

  async function perform(operation: (signal: AbortSignal) => Promise<void>, timeout = 8000) {
    if (view.busy || lifetime.signal.aborted) return false;
    intent++;
    update({ busy: true, notice: '' });
    try {
      await operation(AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]));
      return !lifetime.signal.aborted;
    } catch (error) {
      update({ notice: error instanceof Error ? error.message : '房间操作失败，请重试' });
      return false;
    } finally {
      update({ busy: false });
    }
  }

  // 进度校准只使用最后一次已接受快照，不额外发送网络心跳。
  const driftTimer = setInterval(() => {
    const entry = active;
    const snapshot = entry?.latest;
    if (!entry || view.isHost !== false || !snapshot?.playing || entry.work || view.audioIssue)
      return;
    const state = player.get();
    if (!snapshot.track || !isRoomTrack(state.track, snapshot.track) || state.paused) return;
    const seconds = roomPosition(snapshot, entry.connection?.serverNow() ?? Date.now());
    if (Math.abs(state.currentTime - seconds) > 0.45) void apply(entry, snapshot);
  }, 4000);

  return {
    restore() {
      const before = intent;
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]);
      void client
        .current(signal)
        .then((room) => {
          if (lifetime.signal.aborted || intent !== before || active) return;
          if (room) begin(room, 'restore');
          else clearRoomQueue();
        })
        .catch(() => undefined);
    },
    create() {
      return perform(async (signal) => {
        const { room, invite } = await client.create(signal);
        begin(room, 'create', invite);
      });
    },
    join({ roomId, token }: RoomInviteLink) {
      return perform(async (signal) => {
        if (active?.id === roomId) return;
        void player.prepareRoomAudio().catch(() => undefined);
        const room = await client.join(roomId, token, signal);
        begin(room, 'join');
      });
    },
    rotate() {
      const entry = active;
      return perform(async (signal) => {
        if (!entry) return;
        const invite = await client.rotateInvite(entry.id, signal);
        if (active === entry) update({ invite });
      });
    },
    leave(timeout?: number) {
      const entry = active;
      return perform(async (signal) => {
        if (!entry) return;
        await client.leave(entry.id, signal);
        if (active === entry) closeRoom('已退出房间');
      }, timeout);
    },
    retryAudio() {
      const entry = active;
      if (!entry || entry.latest === undefined) return;
      void player.prepareRoomAudio().catch(() => undefined);
      void apply(entry, entry.latest);
    },
    dispose() {
      lifetime.abort();
      clearInterval(driftTimer);
      closeRoom('', true);
    },
  };
}
