import {
  parseRoomEvent,
  readPeerState,
  readPlaybackState,
  readRoomReady,
  readSignal,
  record,
  type IncomingRoomSignal,
  type RoomPeerState,
  type RoomPlaybackState,
  type RoomReady,
} from './protocol.ts';

type Handlers = {
  active(): boolean;
  ready(data: RoomReady): void;
  room(data: RoomPeerState): void;
  signal(data: IncomingRoomSignal): void;
  playback(data: RoomPlaybackState): void;
  closed(reason: string): void;
  error(): void;
};

export function bindRoomEvents(source: EventSource, callbacks: Handlers) {
  function listen<T>(
    name: string,
    read: (data: unknown) => T | undefined,
    handle: (value: T) => void,
  ) {
    source.addEventListener(name, (incoming: Event) => {
      if (!callbacks.active()) return;
      const parsed = read(parseRoomEvent((incoming as MessageEvent).data));
      if (parsed !== undefined) handle(parsed);
    });
  }

  listen('ready', readRoomReady, callbacks.ready);
  listen('room', readPeerState, callbacks.room);
  listen('signal', readSignal, callbacks.signal);
  listen('playback', readPlaybackState, callbacks.playback);
  listen(
    'closed',
    (value) => {
      const reason = record(value)?.reason;
      return typeof reason === 'string' ? reason : undefined;
    },
    callbacks.closed,
  );
  source.addEventListener('error', callbacks.error);
}
