// Phone Licences (F09; data-sources "Phone: Licences screen", NOTICE): the MIT licence of Routex,
// one entry per data provider with the credit its terms ask for (and the update date where
// required), the coverage limits that affect users, and the not-for-emergencies statement.
import { Card } from 'even-toolkit/web';
import { usePhone } from './context';
import { LICENCE_ENTRIES, licenceText } from './licences-data';
import { ScreenTitle, SectionTitle } from './ui';

export function LicencesScreen() {
  const { t, lang } = usePhone();
  return (
    <div className="px-3 pb-8">
      <ScreenTitle title={t('licences.title')} />
      <Card className="mb-2">
        <p className="text-[15px] tracking-[-0.15px]" role="note">
          {t('licences.emergency')}
        </p>
      </Card>

      <SectionTitle>{t('licences.software')}</SectionTitle>
      <Card className="flex flex-col gap-1">
        <p className="text-[15px] tracking-[-0.15px]">{t('licences.mit')}</p>
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('licences.deps')}</p>
      </Card>

      <SectionTitle>{t('licences.data')}</SectionTitle>
      <p className="mb-2 text-[13px] tracking-[-0.13px] text-text-dim">{t('licences.dataNote')}</p>
      <ul className="flex flex-col gap-2" data-testid="licence-list">
        {LICENCE_ENTRIES.map((entry) => (
          <li key={entry.id} className="rounded-[6px] bg-surface p-4" data-testid={`licence-${entry.id}`}>
            <h3 className="text-[15px] tracking-[-0.15px] text-text">{entry.name}</h3>
            <p className="mt-1 text-[13px] tracking-[-0.13px] text-text-dim">{licenceText(entry, lang)}</p>
            <p className="mt-1 flex flex-wrap gap-x-3">
              {entry.links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('licences.link', { name: `${entry.name}: ${link.label}` })}
                  className="text-[13px] tracking-[-0.13px] text-text underline underline-offset-2"
                >
                  {link.label}
                </a>
              ))}
            </p>
          </li>
        ))}
      </ul>

      <SectionTitle>{t('licences.limits')}</SectionTitle>
      <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('licences.limitsBody')}</p>
    </div>
  );
}
