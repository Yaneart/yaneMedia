import LockIcon from '@mingcute/react/core-regular/lock';
import UnlockIcon from '@mingcute/react/core-regular/unlock';
import { useLayoutEffect, useState } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import { useAuth } from '@/entities/auth';
import { getKidsLock, isKidsPath, setKidsLock, useKidsLock } from '@/features/kids-lock/kidsLock';
import { getKidsPinStatus } from '@/features/kids-lock/kidsPin';
import { Feedback, Logo } from '@/shared';
import { KidsLockDialog } from './KidsLockDialog';
import { useKidsTransition } from './useKidsTransition';

export function KidsSwitcher() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const transitionToHome = useKidsTransition('/');
  const email = useKidsLock();
  const blocker = useBlocker(({ nextLocation }) =>
    Boolean(getKidsLock() && !isKidsPath(nextLocation.pathname)),
  );
  const [dialog, setDialog] = useState<'unlock' | 'exit' | 'setup' | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const isUnlockDialog = dialog === 'unlock' || dialog === 'exit';

  useLayoutEffect(() => {
    if ((!email && isUnlockDialog) || (email && dialog === 'setup')) setDialog(null);
    if (!email && blocker.state === 'blocked') blocker.reset();
  }, [blocker, dialog, email, isUnlockDialog]);

  async function handleLock() {
    setError('');
    if (email) {
      setDialog('unlock');
      return;
    }
    if (state.status !== 'authenticated') {
      setDialog('setup');
      return;
    }
    setPending(true);
    try {
      const { configured, email: ownerEmail } = await getKidsPinStatus();
      if (configured && ownerEmail === state.user.email) setKidsLock(ownerEmail);
      else setDialog('setup');
    } catch {
      setError('Не удалось закрыть замок. Попробуйте ещё раз.');
    } finally {
      setPending(false);
    }
  }

  const Icon = email ? LockIcon : UnlockIcon;
  const lockLabel = email ? 'Открыть замок Kids' : 'Закрыть замок Kids';

  return (
    <>
      <nav className="kids-switch" aria-label="Переключение раздела">
        <Link to="/kids" aria-label="yaneДетям" aria-current="true">
          <Logo compact className="kids-switch-logo" />
          <span className="kids-nav-label">Детям</span>
        </Link>
        {email ? (
          <button type="button" aria-label="Выйти на главную" onClick={() => setDialog('exit')}>
            <Logo className="kids-switch-logo" />
          </button>
        ) : (
          <Link to="/" aria-label="yaneMedia — главная" onClick={transitionToHome}>
            <Logo className="kids-switch-logo" />
          </Link>
        )}
        <button
          type="button"
          className="kids-lock-toggle"
          aria-label={lockLabel}
          aria-pressed={Boolean(email)}
          data-hint={lockLabel}
          disabled={pending || state.status === 'loading'}
          onClick={() => void handleLock()}
        >
          <Icon aria-hidden="true" className="size-5" />
        </button>
      </nav>
      {error && (
        <Feedback tone="error" compact className="mt-2 w-fit bg-popover">
          {error}
        </Feedback>
      )}
      {(email ? isUnlockDialog || blocker.state === 'blocked' : dialog === 'setup') && (
        <KidsLockDialog
          email={email}
          message={
            state.status === 'guest'
              ? 'Войдите в аккаунт и задайте PIN в профиле, чтобы закрыть выход из Kids.'
              : 'Задайте PIN из четырёх цифр в профиле, чтобы закрыть выход из Kids.'
          }
          onClose={() => {
            if (blocker.state === 'blocked') blocker.reset();
            setDialog(null);
          }}
          onUnlock={() => {
            if (getKidsLock() !== email) return;
            setKidsLock(null);
            setDialog(null);
            if (blocker.state === 'blocked') blocker.proceed();
            else if (dialog === 'exit') void navigate('/');
          }}
        />
      )}
    </>
  );
}
