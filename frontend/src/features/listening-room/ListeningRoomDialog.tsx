import { useId, useState } from 'react';
import { Modal, ModalAction } from '../../shared/react/ui.tsx';
import {
  listeningRoomPath,
  readRoomInviteUrl,
  roomInviteFragment,
  type RoomInviteLink,
} from './invite.ts';
import type { ListeningRoomView } from './room-view.ts';

const connectionLabels: Record<ListeningRoomView['status'], string> = {
  connecting: '正在连接房间',
  direct: '浏览器直连',
  fallback: '服务器同步',
  reconnecting: '正在重新连接',
};

function RoomEntry({
  busy,
  queueReady,
  onCreate,
  onJoin,
}: {
  busy: boolean;
  queueReady: boolean;
  onCreate(): void;
  onJoin(invite: RoomInviteLink): void;
}) {
  const errorId = useId();
  const [link, setLink] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="listening-room-entry"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const invite = readRoomInviteUrl(link, window.location.origin);
        setInvalid(!invite);
        if (invite) onJoin(invite);
      }}
    >
      <input
        value={link}
        onChange={(event) => {
          setLink(event.currentTarget.value);
          setInvalid(false);
        }}
        aria-label="邀请链接"
        placeholder="粘贴房主发来的邀请链接"
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
      />
      <div className="listening-room-entry-actions">
        <ModalAction disabled={busy || !queueReady} onClick={onCreate}>
          创建房间
        </ModalAction>
        <ModalAction type="submit" disabled={busy || !link.trim()}>
          加入房间
        </ModalAction>
      </div>
      {!queueReady && <p role="status">正在载入个人队列</p>}
      {invalid && (
        <p id={errorId} role="alert">
          请输入本站有效的「一起听」邀请链接。
        </p>
      )}
    </form>
  );
}

export function ListeningRoomDialog({
  view,
  open,
  invitation,
  invitationRoute,
  queueReady,
  onClose,
  onCreate,
  onJoin,
  onRotate,
  onLeave,
  onRetry,
}: {
  view: ListeningRoomView;
  open: boolean;
  invitation: RoomInviteLink | null;
  invitationRoute: boolean;
  queueReady: boolean;
  onClose(): void;
  onCreate(): void;
  onJoin(invite: RoomInviteLink): void;
  onRotate(): void;
  onLeave(): void;
  onRetry(): void;
}) {
  const [copyResult, setCopyResult] = useState<{ url: string; message: string }>();
  const inviteUrl =
    view.room && view.invite
      ? `${window.location.origin}${listeningRoomPath}${roomInviteFragment({
          roomId: view.room.id,
          token: view.invite.token,
        })}`
      : '';
  const inviteCopy = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopyResult({ url: inviteUrl, message: '已复制邀请链接' });
    } catch {
      setCopyResult({ url: inviteUrl, message: '请在上方选中并复制链接' });
    }
  };
  const joining = invitationRoute && (!invitation || view.room?.id !== invitation.roomId);
  return (
    <Modal
      open={open}
      busy={view.busy}
      onClose={onClose}
      aria-label="一起听"
      className="user-create-dialog listening-room-dialog"
      data-listening-room-dialog
    >
      {view.room && (
        <>
          <p role="status" data-listening-room-status={view.status}>
            {view.room.hostOnline ? connectionLabels[view.status] : '房主离线，等待恢复'}
            <span aria-hidden="true"> · </span>
            {view.room.members.length}/5 人
          </p>
          <ul className="listening-room-members" aria-label="房间成员">
            {view.room.members.map((member) => (
              <li key={member.id}>
                <span>{member.nickname}</span>
                {member.id === view.room?.hostId && <small>房主</small>}
              </li>
            ))}
          </ul>
          {view.isHost && inviteUrl && (
            <input
              aria-label="邀请链接"
              readOnly
              value={inviteUrl}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
          {copyResult?.url === inviteUrl && inviteUrl && <p role="status">{copyResult.message}</p>}
          {view.audioIssue && (
            <p role="status">
              {view.audioIssue === 'blocked'
                ? '浏览器需要你手动允许播放。'
                : '当前歌曲暂时无法播放。'}
            </p>
          )}
          <div className="user-dialog-actions listening-room-actions">
            <ModalAction variant="cancel" disabled={view.busy} onClick={onLeave}>
              {view.isHost ? '结束房间' : '退出房间'}
            </ModalAction>
            {view.audioIssue && (
              <ModalAction disabled={view.busy} onClick={onRetry}>
                重试播放
              </ModalAction>
            )}
            {view.isHost && (
              <ModalAction variant="cancel" disabled={view.busy} onClick={onRotate}>
                重新生成邀请
              </ModalAction>
            )}
            {view.isHost && inviteUrl && (
              <ModalAction disabled={view.busy} onClick={() => void inviteCopy()}>
                复制邀请链接
              </ModalAction>
            )}
          </div>
        </>
      )}
      {joining ? (
        <>
          <p>
            {invitation
              ? view.room
                ? '请先退出当前房间，再加入此邀请。'
                : '加入后将跟随房主的歌曲和播放进度。'
              : '邀请链接缺失或格式无效。'}
          </p>
          {invitation && !view.room && (
            <div className="user-dialog-actions">
              <ModalAction disabled={view.busy} onClick={() => onJoin(invitation)}>
                加入并开始听歌
              </ModalAction>
            </div>
          )}
        </>
      ) : (
        open &&
        !view.room && (
          <RoomEntry busy={view.busy} queueReady={queueReady} onCreate={onCreate} onJoin={onJoin} />
        )
      )}
      {view.notice && <p role="status">{view.notice}</p>}
    </Modal>
  );
}
