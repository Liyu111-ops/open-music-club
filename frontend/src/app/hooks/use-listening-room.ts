import { useEffect, useRef, useState } from 'react';
import type { PlayerController } from '../../features/player/player-core.ts';
import type { MusicQueue } from '../../features/queue/model.ts';
import { initialRoomView } from '../../features/listening-room/room-view.ts';
import { createRoomController } from '../listening-room-controller.ts';

export function useListeningRoom(player?: PlayerController, queue?: MusicQueue) {
  const [view, setView] = useState(initialRoomView);
  const room = useRef<ReturnType<typeof createRoomController> | null>(null);
  useEffect(() => {
    if (!player || !queue) return;
    const controller = createRoomController({ player, personalQueue: queue, onChange: setView });
    room.current = controller;
    controller.restore();
    return () => {
      room.current = null;
      controller.dispose();
    };
  }, [player, queue]);
  return { view, room };
}
