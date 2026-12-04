import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { closeAccount, readAccountClosure } from '../../services/account-closure.ts';
import { Modal, ModalAction } from '../../shared/react/ui.tsx';
import { SettingsRow } from './SettingsControls.tsx';

export function AccountClosureSettings({
  administrator,
  settingsOpen,
  onComplete,
  onBusyChange,
}: {
  administrator: boolean;
  settingsOpen: boolean;
  onComplete(): void;
  onBusyChange(value: boolean): void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <SettingsRow name="注销账号" description="永久删除账号与个人数据">
        <button
          className="account-closure-action"
          ref={opener}
          type="button"
          data-settings-close-account
          onClick={() => setOpen(true)}
        >
          注销账号
        </button>
      </SettingsRow>
      <AccountClosureDialog
        open={settingsOpen && open}
        administrator={administrator}
        onClose={() => setOpen(false)}
        onAfterClose={() => opener.current?.focus({ preventScroll: true })}
        onBusyChange={onBusyChange}
        onComplete={onComplete}
      />
    </>
  );
}

function AccountClosureDialog({
  open,
  administrator,
  onClose,
  onAfterClose,
  onBusyChange,
  onComplete,
}: {
  open: boolean;
  administrator: boolean;
  onClose(): void;
  onAfterClose(): void;
  onBusyChange(value: boolean): void;
  onComplete(): void;
}) {
  const titleId = useId();
  const warningId = useId();
  const [account, setAccount] = useState<Awaited<ReturnType<typeof readAccountClosure>> | null>(
    null,
  );
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const request = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setAccount(null);
    setConfirmed(false);
    setFeedback('');
    void readAccountClosure(controller.signal).then(
      (current) => {
        if (!controller.signal.aborted) setAccount(current);
      },
      () => {
        if (!controller.signal.aborted) setFeedback('无法确认安全状态，请关闭后重试');
      },
    );
    return () => {
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !account || !confirmed) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    onBusyChange(true);
    setFeedback('');
    try {
      await closeAccount(
        account.id,
        String(fields.get('password') || ''),
        String(fields.get('code') || ''),
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        form.reset();
        setConfirmed(false);
        setFeedback(error instanceof Error ? error.message : '未能确认注销结果');
      }
      return;
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
        onBusyChange(false);
      }
    }
    if (!controller.signal.aborted) onComplete();
  }

  return (
    <Modal
      open={open}
      busy={busy}
      onClose={onClose}
      onAfterClose={onAfterClose}
      className="account-closure-dialog"
      data-account-closure-dialog
      closeButton={{ label: '关闭注销确认' }}
      aria-labelledby={titleId}
      aria-describedby={warningId}
    >
      <h2 id={titleId}>永久注销账号</h2>
      <p id={warningId}>
        <strong>注销后无法恢复。</strong>个人资料、好友、歌单和听歌记录将删除，所有登录会话将失效。
        已上传的音乐和封面会保留，上传者身份将移除。
      </p>
      {account && <p className="account-closure-identity">注销账号　{account.email}</p>}
      {administrator && <p>如果你是最后一位管理员，注销后将无人管理站点或审批新成员。</p>}
      {open && (
        <form onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy || !account}>
            <label>
              当前密码
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            {account?.requiresTwoFactor && (
              <label>
                新的认证器验证码
                <input
                  name="code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                />
              </label>
            )}
            <label className="account-closure-confirmation">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.currentTarget.checked)}
                required
              />
              我确认注销账号，且知道此操作不可撤回。
            </label>
          </fieldset>
          {feedback ? (
            <p role="alert">{feedback}</p>
          ) : (
            !account && <p role="status">正在确认安全状态…</p>
          )}
          <div className="user-dialog-actions">
            <ModalAction type="button" variant="cancel" onClick={onClose} disabled={busy}>
              取消
            </ModalAction>
            <ModalAction
              type="submit"
              className="account-closure-action"
              disabled={busy || !confirmed || !account}
            >
              {busy ? '正在注销…' : '确认永久注销'}
            </ModalAction>
          </div>
        </form>
      )}
    </Modal>
  );
}
