import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { Button } from '@/shared';
import {
  campaignFrom,
  externalReferrer,
  metrikaConfigured,
  syncMetrikaPage,
} from '@/shared/lib/yandexMetrika';
import { getAnalyticsPath } from '../router/routeAnalytics';

const storageKey = 'yanemedia:analytics-choice-v1';
type Choice = 'allow' | 'deny';
const AnalyticsSettings = createContext<{
  choice: Choice | null;
  choose: (choice: Choice) => void;
} | null>(null);

function readChoice(): Choice | null {
  try {
    const choice = localStorage.getItem(storageKey);
    return choice === 'allow' || choice === 'deny' ? choice : null;
  } catch {
    return null;
  }
}

export function AnalyticsProvider({ children }: { children: ReactNode }) {
  return metrikaConfigured ? <ConfiguredAnalytics>{children}</ConfiguredAnalytics> : children;
}

function ConfiguredAnalytics({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const path = getAnalyticsPath(pathname);
  const [choice, setChoice] = useState(readChoice);
  const [source] = useState(() => ({
    campaign: path ? campaignFrom(window.location.search) : '',
    referrer: externalReferrer(document.referrer, window.location.origin),
  }));

  useLayoutEffect(() => {
    syncMetrikaPage(choice === 'allow' ? path : null, source.campaign, source.referrer);
  }, [choice, path, source]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setChoice(readChoice());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function choose(next: Choice) {
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // The choice still applies while this screen is open.
    }
    setChoice(next);
  }

  return (
    <AnalyticsSettings.Provider value={path ? { choice, choose } : null}>
      {children}
    </AnalyticsSettings.Provider>
  );
}

export function AnalyticsPreferences() {
  const settings = useContext(AnalyticsSettings);
  const [editing, setEditing] = useState(false);
  if (!settings) return null;
  const { choice, choose } = settings;

  function select(next: Choice) {
    choose(next);
    setEditing(false);
  }

  if (choice && !editing) {
    return (
      <button
        type="button"
        className="mt-6 px-2 py-1 text-xs text-text-secondary underline underline-offset-4"
        onClick={() => setEditing(true)}
      >
        Настройки аналитики
      </button>
    );
  }

  return (
    <section
      aria-label="Настройки аналитики"
      className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-30 ml-auto max-w-md rounded-card border border-border bg-surface-elevated p-4 text-sm text-text-primary shadow-overlay lg:bottom-6 lg:right-6"
    >
      <p className="font-semibold">Разрешить Яндекс Метрику?</p>
      <p className="mt-1 text-text-secondary">
        С вашего разрешения Яндекс Метрика использует cookie и получает данные о посещениях,
        источниках переходов, просмотрах каталога и запуске видео. Выбор можно изменить внизу
        страницы.
      </p>
      <p className="mt-1">
        <a
          className="text-text-secondary underline underline-offset-4"
          href="https://yandex.ru/legal/confidential/"
          target="_blank"
          rel="noreferrer"
        >
          Политика конфиденциальности Яндекса
        </a>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="small" variant="secondary" onClick={() => select('deny')}>
          Не разрешать
        </Button>
        <Button size="small" variant="secondary" onClick={() => select('allow')}>
          Разрешить
        </Button>
      </div>
    </section>
  );
}
