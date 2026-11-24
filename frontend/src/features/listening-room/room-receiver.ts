import type { RoomPeerState, RoomPlayback } from './protocol.ts';

export function createRoomReceiver(onPlayback: (playback: RoomPlayback | null) => void) {
  let host: string | undefined;
  let version = -1;
  let generation = 0;
  const readVersion = (playback: RoomPlayback | null) => playback?.version ?? 0;
  return {
    generation: () => generation,
    hostChanged({ room, peers }: RoomPeerState) {
      const next = peers.find(({ userId }) => userId === room.hostId)?.connectionId;
      if (!next || next === host) return false;
      const replaced = host !== undefined;
      host = next;
      // 新房主可能从较旧备份接手，旧直发版本只在原房主连接内有效。
      if (replaced) {
        version = -1;
        generation++;
      }
      return replaced;
    },
    older: (playback: RoomPlayback | null) => readVersion(playback) < version,
    emit(playback: RoomPlayback | null) {
      const incoming = readVersion(playback);
      if (incoming <= version) return;
      version = incoming;
      onPlayback(playback);
    },
  };
}
