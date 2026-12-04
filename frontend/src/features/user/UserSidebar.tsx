import { useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import LineSidebar from '../../shared/react/LineSidebar.tsx';
import { Icon } from '../../shared/react/ui.tsx';
import { sections, type UserSection } from './types.ts';
import type { useProfile } from './hooks/use-profile.ts';

function UserNickname({
  nickname,
  canEdit,
  save,
}: {
  nickname: string;
  canEdit: boolean;
  save(value: string): Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  function close() {
    restoreFocus.current = true;
    setDraft(null);
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || draft === null) return;
    setSaving(true);
    setError('');
    try {
      await save(draft);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '昵称保存失败');
      input.current?.focus({ preventScroll: true });
    } finally {
      setSaving(false);
    }
  }

  return editing ? (
    <>
      <form
        className="user-nickname-edit"
        onSubmit={(event) => void submit(event)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            if (!saving) close();
          }
        }}
      >
        <input
          ref={input}
          aria-label="昵称"
          value={draft}
          maxLength={80}
          readOnly={saving}
          aria-invalid={Boolean(error)}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        <button type="submit" aria-label="保存昵称" title="保存昵称" disabled={saving}>
          <Icon name="right" />
        </button>
        <button
          type="button"
          aria-label="取消修改昵称"
          title="取消修改昵称"
          disabled={saving}
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </form>
      {error && (
        <p className="user-identity-error" role="alert">
          {error}
        </p>
      )}
    </>
  ) : (
    <button
      ref={trigger}
      type="button"
      className="user-nickname"
      data-user-nickname
      title={nickname}
      aria-label={`修改昵称：${nickname}`}
      disabled={!canEdit}
      onClick={() => setDraft(nickname)}
    >
      {nickname}
    </button>
  );
}

export function UserSidebar({
  active,
  expanded,
  role,
  section,
  profile,
  onSectionChange,
}: {
  active: boolean;
  expanded: boolean;
  role: 'admin' | 'user';
  section: UserSection;
  profile: ReturnType<typeof useProfile>;
  onSectionChange: (section: UserSection) => void;
}) {
  const {
    nickname,
    saveNickname,
    profileRef,
    avatarUrl,
    avatarSrc,
    avatarFeedback,
    avatarInputRef,
    onAvatarChange,
    chooseAvatar,
  } = profile;
  const visibleSections =
    role === 'admin'
      ? [...sections, { id: 'admin' as const, label: '申请审核', english: 'ADMINISTRATION' }]
      : sections;
  const changeSection = onSectionChange;
  return (
    <>
      <p className="user-eyebrow">MEMBER ARCHIVE / 个人音乐空间</p>
      <div className="user-profile">
        <button
          type="button"
          className="user-avatar"
          data-user-avatar-choose
          aria-label="选择本地图片作为头像"
          onClick={chooseAvatar}
        >
          <span data-user-avatar-placeholder hidden={Boolean(avatarUrl)}>
            OMC
          </span>
          <img data-user-avatar-image hidden={!avatarUrl} src={avatarSrc} alt="用户头像" />
          <b>更换头像</b>
          <i></i>
        </button>
        <input
          ref={avatarInputRef}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          data-user-avatar-file
          aria-label="选择头像图片"
          tabIndex={-1}
          onChange={(event) => void onAvatarChange(event)}
        />
      </div>
      <div className="user-identity">
        <UserNickname
          key={profileRef.current?.id}
          nickname={nickname}
          canEdit={Boolean(profileRef.current)}
          save={saveNickname}
        />
        <p
          className={avatarFeedback.error ? 'user-identity-error' : 'sr-only'}
          data-user-avatar-feedback
          role="status"
        >
          {avatarFeedback.message}
        </p>
      </div>
      <LineSidebar
        ariaLabel="个人音乐分类"
        items={visibleSections.map((item) => item.label)}
        activeIndex={visibleSections.findIndex((item) => item.id === section)}
        enabled={active && expanded}
        showIndex={false}
        markerLength={26}
        markerGap={12}
        maxShift={12}
        itemGap={16}
        fontSize={0.83}
        className="member-line-sidebar"
        getItemProps={(index) => ({
          'data-user-tab': visibleSections[index].id,
          title: visibleSections[index].label,
        })}
        renderLabel={(label, index) => (
          <>
            <strong>{label}</strong>
            {visibleSections[index].english && <small>{visibleSections[index].english}</small>}
          </>
        )}
        onItemClick={(index) => changeSection(visibleSections[index].id)}
      />
      <p className="user-sidebar-foot">
        <i></i> YOUR MUSIC, YOUR ARCHIVE
        <br />
        音乐从这里开始归档
      </p>
    </>
  );
}
