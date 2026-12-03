import { lazy, Suspense, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ErrorBoundary } from '../shared/react/ErrorBoundary.tsx';
import type { WorkspaceRoute } from './routes.ts';
import type { Role } from './hooks/use-auth-machine.ts';
import { usePlaybackSession } from './hooks/use-playback-session.ts';
import {
  listeningRoomPath,
  readRoomInvite,
  type RoomInviteLink,
} from '../features/listening-room/invite.ts';
import { ListeningRoomDialog } from '../features/listening-room/ListeningRoomDialog.tsx';
import { useListeningRoom } from './hooks/use-listening-room.ts';
import { workspacePaths } from './routes.ts';

const Workspace = lazy(() => import('./Workspace.tsx'));

export function SessionWorkspace({
  onLogout,
  onAccountClosed,
  role,
  page,
  onNavigate,
}: {
  onLogout(): Promise<void>;
  onAccountClosed(): void;
  role: Role;
  page: WorkspaceRoute;
  onNavigate(page: WorkspaceRoute): void;
}) {
  const { session, footprintRevision, recentPlaybackRevision } = usePlaybackSession();
  const { view, room } = useListeningRoom(session?.player, session?.queue);
  const location = useLocation();
  const navigate = useNavigate();
  const [panelOpen, setPanelOpen] = useState(false);
  const [queueReady, setQueueReady] = useState(false);
  const invitationRoute = location.pathname === listeningRoomPath;
  const invitation = invitationRoute ? readRoomInvite(location.hash) : null;
  const closePanel = () => {
    setPanelOpen(false);
    if (invitationRoute) navigate(workspacePaths.archive, { replace: true });
  };
  const join = async (link: RoomInviteLink) => {
    const joined = await room.current?.join(link);
    if (joined) {
      if (invitationRoute) navigate(workspacePaths.archive, { replace: true });
      setPanelOpen(true);
    }
  };
  if (!session) return null;
  const { flushLastPlayed, ...workspaceSession } = session;
  return (
    <ErrorBoundary>
      <Suspense fallback={null}>
        <Workspace
          {...workspaceSession}
          page={page}
          onNavigate={onNavigate}
          role={role}
          footprintRevision={footprintRevision}
          recentPlaybackRevision={recentPlaybackRevision}
          onLogout={async () => {
            if (view.room) await room.current?.leave(1500);
            await flushLastPlayed();
            await onLogout();
          }}
          onAccountClosed={onAccountClosed}
          onOpenRoom={() => setPanelOpen(true)}
          onPersonalQueueReady={() => setQueueReady(true)}
        />
      </Suspense>
      <ListeningRoomDialog
        view={view}
        open={panelOpen || invitationRoute}
        invitation={invitation}
        invitationRoute={invitationRoute}
        queueReady={queueReady}
        onClose={closePanel}
        onCreate={() => void room.current?.create()}
        onJoin={(link) => void join(link)}
        onRotate={() => void room.current?.rotate()}
        onLeave={() => void room.current?.leave()}
        onRetry={() => room.current?.retryAudio()}
      />
      {!panelOpen && !invitationRoute && view.notice && (
        <p className="collection-feedback listening-room-notice" role="status">
          {view.notice}
        </p>
      )}
    </ErrorBoundary>
  );
}
