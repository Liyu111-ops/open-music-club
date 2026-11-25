import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { verifyTwoFactor, type LoginCredentials } from '../../services/auth/session.ts';
import { Brand, Icon, IconButton, Modal, ModalAction } from '../../shared/react/ui.tsx';
import { useReducedMotion } from '../../shared/react/hooks.ts';
import CodeSlots, { type CodeSlotsStatus } from '../../shared/react/react-bits/CodeSlots.tsx';
import { LoginBackgroundEffect } from '../../shared/react/LoginBackgroundEffect.tsx';
import { TwoFactorPanel } from './TwoFactorPanel.tsx';
import { ForgotPasswordDialog } from './ForgotPasswordDialog.tsx';
import { AccessApplicationDialog } from './AccessApplicationDialog.tsx';

type Role = 'admin' | 'user';
type AuthenticationResult = {
  role?: Role;
  requiresTwoFactor?: boolean;
  enrollmentRequired?: boolean;
};

function FactorChallenge({
  onVerified,
  onBusyChange,
}: {
  onVerified: (role: Role) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [status, setStatus] = useState<CodeSlotsStatus>('idle');
  const form = useRef<HTMLFormElement>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const submitting = useRef(false);
  const callbacks = useRef({ onVerified, onBusyChange });
  callbacks.current = { onVerified, onBusyChange };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      callbacks.current.onBusyChange(false);
    };
  }, []);
  useEffect(() => {
    if (!busy) form.current?.querySelector<HTMLInputElement>('[name="code"]')?.focus();
  }, [busy, recovery]);
  async function verify(value: string, recoveryMode: boolean) {
    if (submitting.current || !value.trim() || (!recoveryMode && !/^\d{6}$/.test(value))) return;
    submitting.current = true;
    const id = ++generation.current;
    setBusy(true);
    setFeedback('正在验证…');
    setStatus('idle');
    callbacks.current.onBusyChange(true);
    try {
      const user = await verifyTwoFactor(value.trim(), recoveryMode);
      if (mounted.current && generation.current === id) {
        setStatus('success');
        setFeedback('验证通过');
        // 成功后保持禁用直至登录弹窗退出，防止过渡期间重复提交。
        callbacks.current.onVerified(user.role);
      }
    } catch (error) {
      if (mounted.current && generation.current === id) {
        setFeedback(error instanceof Error ? error.message : '验证失败');
        setCode('');
        setStatus('error');
        setBusy(false);
        submitting.current = false;
        callbacks.current.onBusyChange(false);
      }
    }
  }
  return (
    <form
      ref={form}
      className={`factor-challenge${recovery ? ' is-recovery' : ''}`}
      data-login-factor
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        void verify(code, recovery);
      }}
    >
      <h2 id="authenticator-title">
        {recovery ? '输入一组未使用的恢复码' : '输入 6 位认证器验证码'}
      </h2>
      {recovery ? (
        <input
          className="factor-recovery-input"
          name="code"
          aria-label="恢复码"
          inputMode="text"
          autoComplete="off"
          maxLength={35}
          spellCheck={false}
          required
          disabled={busy}
          value={code}
          onChange={(event) => setCode(event.currentTarget.value)}
        />
      ) : (
        <CodeSlots
          value={code}
          autoFocus
          ariaLabel="验证码"
          status={status}
          disabled={busy}
          onChange={(value) => {
            setCode(value);
            if (!submitting.current) setStatus('idle');
          }}
          onComplete={(value) => void verify(value, false)}
          slotSize={36}
          gap={6}
          radius={6}
        />
      )}
      <label className="factor-recovery-option">
        <input
          type="checkbox"
          name="recovery"
          checked={recovery}
          disabled={busy}
          onChange={(event) => {
            setRecovery(event.currentTarget.checked);
            setCode('');
            setStatus('idle');
            setFeedback('');
          }}
        />
        使用恢复码
      </label>
      {recovery && (
        <ModalAction className="factor-confirm" type="submit" disabled={busy}>
          确认登录
        </ModalAction>
      )}
      <p role="status" data-factor-feedback>
        {feedback}
      </p>
    </form>
  );
}

export function LoginPage({
  onAuthenticate,
  onVerified,
}: {
  onAuthenticate?: (credentials: LoginCredentials) => Promise<AuthenticationResult>;
  onVerified?: (role: Role) => void;
}) {
  const reduced = useReducedMotion();
  const [visible, setVisible] = useState(false);
  const [forgot, setForgot] = useState<'open' | 'closing' | null>(null);
  const forgotTrigger = useRef<HTMLButtonElement>(null);
  const [application, setApplication] = useState<'open' | 'closing' | null>(null);
  const [busy, setBusy] = useState(false);
  const [factor, setFactor] = useState<'challenge' | 'enrollment' | null>(null);
  const [factorBusy, setFactorBusy] = useState(false);
  const [closingFactor, setClosingFactor] = useState<{ role?: Role } | null>(null);
  const [label, setLabel] = useState('验证身份');
  const [status, setStatus] = useState('勾选保持登录后，下次进入将自动确认身份');
  const password = useRef<HTMLInputElement>(null);
  const applicationTrigger = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const factorBusyRef = useRef(false);
  const closingRef = useRef(false);
  const generation = useRef(0);
  const callbacks = useRef({ onAuthenticate, onVerified });
  callbacks.current = { onAuthenticate, onVerified };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  const reportFactorBusy = (value: boolean) => {
    if (!mounted.current) return;
    factorBusyRef.current = value;
    setFactorBusy(value);
  };
  const verified = (role: Role) => {
    setLabel('认证通过');
    setStatus(role === 'admin' ? '管理员身份已由服务器确认' : '成员身份已由服务器确认');
    callbacks.current.onVerified?.(role);
  };
  const closeFactor = (role?: Role) => {
    if (!mounted.current || !factor || closingRef.current || (factorBusyRef.current && !role))
      return;
    closingRef.current = true;
    setClosingFactor({ role });
  };
  const finishFactorClose = () => {
    if (!mounted.current || !closingFactor) return;
    setFactor(null);
    setClosingFactor(null);
    setFactorBusy(false);
    factorBusyRef.current = false;
    closingRef.current = false;
    if (closingFactor.role) verified(closingFactor.role);
    else {
      submitting.current = false;
      setBusy(false);
      setLabel('验证身份');
      setStatus('两步验证未完成，请重新输入密码登录');
      password.current?.focus();
    }
  };
  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || factor || application) return;
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get('email') || '');
    const secret = String(fields.get('password') || '');
    if (!email.trim() || !secret) {
      setStatus('请输入邮箱和密码');
      return;
    }
    if (!callbacks.current.onAuthenticate) {
      setStatus('登录服务尚未连接');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setLabel('正在验证身份');
    setStatus('正在建立安全会话…');
    const id = ++generation.current;
    try {
      const result = await callbacks.current.onAuthenticate({
        email,
        password: secret,
        rememberMe: fields.get('rememberMe') === 'on',
      });
      if (!mounted.current || generation.current !== id) return;
      if (password.current) password.current.value = '';
      if (result.requiresTwoFactor) {
        setLabel('等待两步验证');
        setStatus('密码正确，请在弹窗中完成两步验证；过期后请重新登录');
        setFactor(result.enrollmentRequired ? 'enrollment' : 'challenge');
        return;
      }
      if (result.role === 'admin' || result.role === 'user') verified(result.role);
      else {
        // 过期或未确认的响应不具备进入应用的权限。
        submitting.current = false;
        setBusy(false);
        setLabel('验证身份');
        setStatus('登录会话未能通过服务器确认');
      }
    } catch (error) {
      if (!mounted.current || generation.current !== id) return;
      if (password.current) password.current.value = '';
      submitting.current = false;
      setBusy(false);
      setLabel('验证身份');
      setStatus(error instanceof Error ? error.message : '登录失败，请稍后重试');
    }
  }
  return (
    <div
      className="login-shell"
      data-login-shell
      style={{ '--panel-progress': 1 } as CSSProperties}
    >
      <LoginBackgroundEffect />
      <Brand statistics={false} />
      <div className="brand-lockup login-layout-spacer" aria-hidden="true" inert>
        <p className="brand-name">OPEN MUSIC CLUB</p>
        <p className="brand-subtitle">MUSIC ARCHIVE&nbsp;&nbsp;/&nbsp;&nbsp;社区音乐终端</p>
        <p className="brand-note">
          <span />
          音乐连接彼此&nbsp;&nbsp;&nbsp;记录此刻与未来
        </p>
      </div>
      <main className="access-layout">
        <motion.section
          className="access-stack"
          aria-labelledby="login-title"
          data-motion="panel"
          initial={reduced ? false : { opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: reduced ? 0 : 0.36, duration: reduced ? 0 : 1.04, ease: 'linear' }}
        >
          <form
            className="access-panel"
            data-login-form
            noValidate
            onSubmit={(event) => void authenticate(event)}
          >
            <div className="panel-rail">
              <span className="panel-index">01</span>
              <span>ACCESS</span>
              <span className="panel-mode">MEMBER LOGIN</span>
              <span className="panel-cross" aria-hidden="true">
                ＋
              </span>
            </div>
            <div className="panel-content">
              <div className="panel-heading">
                <p className="eyebrow">SECURE MEMBER ENTRY</p>
                <h1 id="login-title">ACCESS / 成员登录</h1>
                <p>登录你的账户，继续探索音乐与故事</p>
              </div>
              <label className="field-label" htmlFor="email">
                <span>
                  邮箱地址&nbsp;&nbsp;<small>EMAIL</small>
                  <b>*</b>
                </span>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@example.com"
                />
              </label>
              <label className="field-label" htmlFor="password">
                <span>
                  密码&nbsp;&nbsp;<small>PASSWORD</small>
                  <b>*</b>
                </span>
                <span className="password-field">
                  <input
                    ref={password}
                    id="password"
                    name="password"
                    type={visible ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="请输入密码"
                  />
                  <IconButton
                    icon={visible ? 'eye' : 'eyeOff'}
                    type="button"
                    className={`reveal-password${visible ? ' is-visible' : ''}`}
                    data-reveal-password
                    aria-label={visible ? '隐藏密码' : '显示密码'}
                    aria-pressed={visible}
                    onClick={() => setVisible((value) => !value)}
                  />
                </span>
              </label>
              <div className="form-options">
                <label>
                  <input type="checkbox" name="rememberMe" data-remember-me />
                  <span>保持登录状态</span>
                </label>
                <button
                  ref={forgotTrigger}
                  className="text-action"
                  type="button"
                  data-forgot-password-open
                  disabled={busy || factor !== null || application !== null}
                  onClick={() => setForgot('open')}
                >
                  忘记密码
                </button>
                <button
                  ref={applicationTrigger}
                  className="text-action login-application-entry"
                  type="button"
                  data-application-open
                  disabled={busy || factor !== null || forgot !== null}
                  onClick={() => setApplication('open')}
                >
                  申请账号
                  <Icon name="right" />
                </button>
              </div>
              <button className="primary-action" type="submit" disabled={busy}>
                <span data-submit-label>{label}</span>
                <Icon name="right" />
              </button>
              <p className="form-footnote login-layout-spacer" aria-hidden="true">
                &nbsp;
              </p>
              <p
                className={`preview-notice${busy && !factor && label === '正在验证身份' ? ' is-running' : ''}`}
                role="status"
                data-preview-status
              >
                {status}
              </p>
            </div>
          </form>
          <div
            className="authenticator-panel login-layout-spacer"
            data-login-factor-spacer
            aria-hidden="true"
            inert
          >
            <div className="panel-rail">
              <span className="panel-index">02</span>
              <span>AUTHENTICATOR</span>
              <span className="panel-mode">AFTER PASSWORD</span>
              <span className="panel-cross" aria-hidden="true">
                ＋
              </span>
            </div>
            <div className="authenticator-content">
              <div>
                <h2>AUTHENTICATOR / 两步验证</h2>
                <p>密码验证通过后，在这里输入认证器生成的验证码</p>
              </div>
              <div className="code-preview" aria-hidden="true">
                {Array.from({ length: 6 }, (_, index) => (
                  <span key={index} />
                ))}
              </div>
              <p className="authenticator-state">
                <span /> WAITING FOR PRIMARY ACCESS
              </p>
            </div>
          </div>
        </motion.section>
      </main>
      {forgot && (
        <ForgotPasswordDialog
          open={forgot === 'open'}
          onClose={() => setForgot('closing')}
          onAfterClose={() => {
            setForgot(null);
            forgotTrigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {application && (
        <AccessApplicationDialog
          open={application === 'open'}
          onClose={() => setApplication('closing')}
          onAfterClose={() => {
            setApplication(null);
            applicationTrigger.current?.focus();
          }}
        />
      )}
      <Modal
        open={factor !== null && closingFactor === null}
        onClose={() => closeFactor()}
        onAfterClose={finishFactorClose}
        busy={factorBusy}
        closeButton={{ label: '关闭两步验证', marker: 'data-login-factor-close' }}
        className={`login-factor-dialog${factor === 'challenge' ? ' is-challenge' : ''}`}
        data-login-factor-dialog
        aria-labelledby={factor === 'enrollment' ? 'settings-section-title' : 'authenticator-title'}
      >
        <section className="authenticator-panel is-active">
          <div className="authenticator-content" data-login-factor-content>
            {factor === 'enrollment' && (
              <TwoFactorPanel onComplete={closeFactor} onBusyChange={reportFactorBusy} />
            )}
            {factor === 'challenge' && (
              <FactorChallenge onVerified={closeFactor} onBusyChange={reportFactorBusy} />
            )}
          </div>
        </section>
      </Modal>
    </div>
  );
}
