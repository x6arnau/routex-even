// Phone UI shell (architecture §2.1): even-toolkit AppShell with a header and a bottom tab bar
// (Search, Places, Route, Settings); Licences opens from Settings. Hash routing (main.tsx): the
// packaged app loads index.html from the Even app's local package, where there is no server to
// rewrite deep links, so the route lives in the fragment. The phone UI is optional: the glasses
// run without it (glasses-main.ts has no React dependency).
import { AppShell } from 'even-toolkit/web';
import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { PhoneKey } from './i18n/phone';
import { PhoneProvider, useJourney, usePhone } from './phone/context';
import { LicencesScreen } from './phone/licences';
import { PlacesScreen } from './phone/places';
import { RoutePreviewScreen } from './phone/route-preview';
import { SearchScreen } from './phone/search';
import { SettingsScreen } from './phone/settings';
import type { PhoneBus } from './store/phone-bus';
import type { Store } from './store/storage';

const TABS: ReadonlyArray<{ path: string; key: PhoneKey }> = [
  { path: '/search', key: 'nav.search' },
  { path: '/places', key: 'nav.places' },
  { path: '/route', key: 'nav.route' },
  { path: '/settings', key: 'nav.settings' },
];

function Header() {
  const { t } = usePhone();
  const journey = useJourney();
  const dot = journey.glasses === 'connected' ? 'bg-positive' : journey.glasses === 'unavailable' ? 'bg-negative' : 'bg-text-dim';
  const label = journey.glasses === 'connected' ? t('glasses.ok') : journey.glasses === 'unavailable' ? t('glasses.unavailable') : t('glasses.connecting');
  return (
    <header className="flex items-center justify-between gap-3 px-3 pt-3 pb-2">
      <div className="min-w-0">
        <p className="text-[20px] tracking-[-0.6px] text-text">Routex</p>
        <p className="truncate text-[13px] tracking-[-0.13px] text-text-dim">{t('app.subtitle')}</p>
      </div>
      <span className="flex shrink-0 items-center gap-1.5" title={label}>
        <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} />
        <span className="sr-only">{label}</span>
      </span>
    </header>
  );
}

function TabBar() {
  const { t } = usePhone();
  const location = useLocation();
  const navigate = useNavigate();
  const active = TABS.find((tab) => location.pathname.startsWith(tab.path))?.path ?? (location.pathname.startsWith('/licences') ? '/settings' : '');
  return (
    <nav aria-label={t('nav.label')} className="border-t border-border bg-surface">
      <ul className="flex">
        {TABS.map((tab) => {
          const current = active === tab.path;
          return (
            <li key={tab.path} className="flex-1">
              <button
                type="button"
                onClick={() => navigate(tab.path)}
                aria-current={current ? 'page' : undefined}
                data-testid={`tab-${tab.path.slice(1)}`}
                className={`flex h-14 w-full flex-col items-center justify-center text-[15px] tracking-[-0.15px] cursor-pointer transition-colors ${
                  current ? 'text-text font-normal' : 'text-text-dim hover:text-text'
                }`}
              >
                <span>{t(tab.key)}</span>
                <span aria-hidden="true" className={`mt-1 h-0.5 w-6 rounded-full ${current ? 'bg-accent' : 'bg-transparent'}`} />
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Screens() {
  const { lang } = usePhone();
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return (
    <AppShell header={<Header />} footer={<TabBar />}>
      <main>
        <Routes>
          <Route path="/search" element={<SearchScreen />} />
          <Route path="/places" element={<PlacesScreen />} />
          <Route path="/route" element={<RoutePreviewScreen />} />
          <Route path="/settings" element={<SettingsScreen />} />
          <Route path="/licences" element={<LicencesScreen />} />
          <Route path="*" element={<Navigate to="/search" replace />} />
        </Routes>
      </main>
    </AppShell>
  );
}

export interface AppProps {
  store: Store;
  bus: PhoneBus;
}

export default function App({ store, bus }: AppProps) {
  return (
    <PhoneProvider store={store} bus={bus} {...(typeof navigator !== 'undefined' ? { navigatorLanguage: navigator.language } : {})}>
      <Screens />
    </PhoneProvider>
  );
}
