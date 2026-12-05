// Phone Settings (F10 language, lift preference, F17 phone-compass opt-in; architecture §2.1).
// Every change is written to `routex.settings` (shared store) and sent as `settingsChanged`, so
// the glasses switch language at once, read `preferLift` at the next routeChosen, and start or
// stop the compass listener. The compass switch asks for the motion permission inside the tap
// (iOS requires a user gesture) and stays off when it is refused or unsupported.
// Dev builds add the dev panel (src/dev/dev-panel.tsx, lazy, never in production bundles) and
// say the server is the local dev proxy; with `storeShot=1` (src/dev/phone-dev.ts) both are left
// out, so screenshots show only what a production build shows.
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router';
import { workerConfig } from '../config';
import { requestCompassPermission } from '../location/compass';
import type { LanguageSetting } from '../store/settings';
import { Button } from 'even-toolkit/web';
import { useJourney, usePhone } from './context';
import { onRadioGroupKeyDown, radioTabIndex, ScreenTitle, SectionTitle, Status, SwitchRow } from './ui';

const LANGUAGES: readonly LanguageSetting[] = ['auto', 'es', 'en'];

// Folded to `null` in production builds: the dev panel chunk is never emitted (check-bundle).
const DevPanel = import.meta.env.DEV ? lazy(() => import('../dev/dev-panel')) : null;

/** Dev-only screenshot mode; `import.meta.env.DEV` folds this to `false` in production builds. */
function storeShot(): boolean {
  return import.meta.env.DEV && document.documentElement.dataset.routexStoreShot === '1';
}

export function SettingsScreen() {
  const { t, settings, saveSettings } = usePhone();
  // The production line shows the deployed Worker URL, which a dev build does not know.
  const shotMode = storeShot();
  const journey = useJourney();
  const [compassNote, setCompassNote] = useState<string | null>(null);

  const onCompass = async (on: boolean) => {
    setCompassNote(null);
    if (!on) {
      saveSettings({ compass: false });
      return;
    }
    const permission = await requestCompassPermission();
    if (permission === 'granted') saveSettings({ compass: true });
    else {
      // Refused (or no compass): the setting goes off rather than showing On with no readings.
      if (settings.compass) saveSettings({ compass: false });
      setCompassNote(t(permission === 'denied' ? 'settings.compassDenied' : 'settings.compassUnsupported'));
    }
  };

  return (
    <div className="px-3 pb-8">
      <ScreenTitle title={t('settings.title')} />

      <SectionTitle>{t('settings.language')}</SectionTitle>
      {/* even-toolkit SegmentedControl look, as a radio group (its buttons carry no checked state). */}
      <div
        role="radiogroup"
        aria-label={t('settings.language')}
        data-testid="language"
        onKeyDown={(e) => onRadioGroupKeyDown(e, LANGUAGES, LANGUAGES.indexOf(settings.language), (language) => saveSettings({ language }))}
        className="flex w-full items-stretch rounded-[6px] bg-surface-lighter p-0.5 min-h-9">
        {LANGUAGES.map((value, i) => {
          const checked = settings.language === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={radioTabIndex(i, LANGUAGES.indexOf(settings.language))}
              data-testid={`language-${value}`}
              onClick={() => saveSettings({ language: value })}
              className={`flex-1 flex items-center justify-center rounded-[4px] px-3 py-1 text-[15px] tracking-[-0.15px] cursor-pointer transition-all ${
                checked ? 'bg-surface text-text shadow-[0_1px_3px_rgba(0,0,0,0.12),0_1px_2px_rgba(0,0,0,0.06)]' : 'text-text-dim hover:text-text'
              }`}
            >
              {t(`settings.language.${value}`)}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-[13px] tracking-[-0.13px] text-text-dim">{t('settings.languageHint')}</p>

      <SectionTitle>{t('settings.navigation')}</SectionTitle>
      <div className="flex flex-col gap-px overflow-hidden rounded-[6px] bg-border">
        <SwitchRow label={t('settings.preferLift')} hint={t('settings.preferLiftHint')} checked={settings.preferLift} onChange={(on) => saveSettings({ preferLift: on })} />
        <SwitchRow label={t('settings.compass')} hint={t('settings.compassHint')} checked={settings.compass} onChange={(on) => void onCompass(on)} />
      </div>
      {settings.compass && journey.compassBlocked && !compassNote && (
        <div className="mt-2 flex items-center gap-3" data-testid="compass-blocked">
          <Status className="flex-1">{t('settings.compassBlocked')}</Status>
          {/* The permission is asked inside this tap (iOS needs a user gesture). */}
          <Button size="sm" onClick={() => void onCompass(true)} data-testid="compass-reenable">
            {t('settings.compassReenable')}
          </Button>
        </div>
      )}
      {compassNote && (
        <Status tone="error" className="mt-2">
          {compassNote}
        </Status>
      )}

      <SectionTitle>{t('settings.about')}</SectionTitle>
      <div className="flex flex-col gap-2">
        <Link to="/licences" className="flex items-center justify-between rounded-[6px] bg-surface px-4 py-3 text-[15px] tracking-[-0.15px] text-text" data-testid="to-licences">
          <span>{t('settings.licences')}</span>
          <span aria-hidden="true" className="text-text-dim">
            ›
          </span>
        </Link>
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('settings.notEmergency')}</p>
        {!shotMode && <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('settings.server', { label: workerConfig.label })}</p>}
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('settings.stored')}</p>
      </div>

      {DevPanel && !shotMode && (
        <Suspense fallback={null}>
          <DevPanel />
        </Suspense>
      )}
    </div>
  );
}
