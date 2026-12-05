// Phone Search (F01): ICGC + Photon autocomplete (src/data/geocode.ts: ≥ 3 characters, 300 ms
// debounce, stale answers dropped), biased to the glasses' last fix (rounded, privacy.md).
// Picking a result plans the route on the glasses (phone bus `plan` → the same engine event as
// S2) and opens the route preview. `?save=home|work|favourite` turns the screen into a place
// picker for the Places screen. With an empty box it lists your places (tap = plan there).
import { Button, SearchBar } from 'even-toolkit/web';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { Place } from '../../shared/types';
import { geocoder, GeocodeSearch, type SearchState } from '../data/geocode';
import type { PhoneKey } from '../i18n/phone';
import { addFavourite, asSavedPlace, setSlot } from '../store/places';
import type { PhoneRejectReason } from '../store/phone-bus';
import { useJourney, usePhone } from './context';
import { KindBadge, placeSubtitle, ScreenTitle, SectionTitle, Status } from './ui';

type SaveMode = 'home' | 'work' | 'favourite';

function saveMode(raw: string | null): SaveMode | null {
  return raw === 'home' || raw === 'work' || raw === 'favourite' ? raw : null;
}

export const REJECT_KEY: Record<PhoneRejectReason, PhoneKey> = {
  noGlasses: 'glasses.unavailable',
  busy: 'plan.busy',
  notReady: 'plan.notReady',
};

export function SearchScreen() {
  const { t, lang, store, places, recents, placesChanged, send } = usePhone();
  const journey = useJourney();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const mode = saveMode(params.get('save'));
  const [text, setText] = useState('');
  const [state, setState] = useState<SearchState>({ status: 'idle', text: '', results: [], seq: 0 });
  const [openSave, setOpenSave] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const session = useRef<GeocodeSearch | null>(null);

  useEffect(() => {
    const s = new GeocodeSearch({ backend: geocoder() });
    session.current = s;
    const off = s.subscribe(setState);
    return () => {
      off();
      s.dispose();
      session.current = null;
    };
  }, []);

  const onType = (value: string) => {
    setText(value);
    setNotice(null);
    setOpenSave(null);
    session.current?.update(value, journey.bias);
  };

  const plan = (place: Place) => {
    const result = send({ type: 'plan', place });
    if (result.ok) navigate('/route');
    else setNotice({ text: t(REJECT_KEY[result.reason]), tone: 'error' });
  };

  const save = (place: Place, as: SaveMode) => {
    const saved = asSavedPlace(place);
    if (as === 'favourite') {
      const r = addFavourite(store, saved);
      if (!r.ok) {
        setNotice({ text: t(r.reason === 'full' ? 'search.full' : 'search.duplicate'), tone: 'error' });
        return false;
      }
    } else {
      setSlot(store, as, saved);
    }
    placesChanged();
    setOpenSave(null);
    setNotice({ text: t('search.saved', { name: place.name }), tone: 'ok' });
    return true;
  };

  const pick = (place: Place) => {
    if (mode && save(place, mode)) navigate('/places');
  };

  const quick = useMemo(() => {
    const out: Array<{ place: Place; tag: string }> = [];
    if (places.home) out.push({ place: places.home, tag: t('places.home') });
    if (places.work) out.push({ place: places.work, tag: t('places.work') });
    for (const p of places.favourites) out.push({ place: p, tag: '★' });
    for (const p of recents) out.push({ place: p, tag: t('places.recents') });
    return out;
  }, [places, recents, t]);

  const titleKey: PhoneKey = mode ? (`search.title.${mode}` as PhoneKey) : 'search.title';
  const away = (d: string) => t('search.away', { d });
  const showResults = state.text.length > 0 && state.status !== 'short' && state.status !== 'idle';

  let status: string | null = null;
  if (state.status === 'short' || (state.status === 'idle' && text.trim().length > 0)) status = t('search.hint');
  else if (state.status === 'loading') status = t('search.loading');
  else if (state.status === 'done') status = state.results.length ? t(state.results.length === 1 ? 'search.count.one' : 'search.count.other', { n: state.results.length }) : t('search.none', { q: state.text });

  return (
    <div className="px-3 pb-8">
      <ScreenTitle title={t(titleKey)} />
      <label htmlFor="routex-search" className="sr-only">
        {t('search.label')}
      </label>
      <SearchBar
        id="routex-search"
        data-testid="search-input"
        value={text}
        onChange={(e) => onType(e.target.value)}
        placeholder={t('search.placeholder')}
        autoComplete="off"
        enterKeyHint="search"
        aria-describedby="routex-search-status"
      />
      <div id="routex-search-status" className="mt-2 min-h-5">
        {state.status === 'error' ? (
          <div className="flex items-center gap-3">
            <Status tone="error" className="flex-1">
              {t('search.error')}
            </Status>
            <Button size="sm" variant="default" onClick={() => session.current?.retry()} data-testid="search-retry">
              {t('search.retry')}
            </Button>
          </div>
        ) : (
          <Status>{status ?? (text ? '' : t('search.hint'))}</Status>
        )}
        {state.status === 'done' && state.partial && <Status className="mt-1">{t('search.partial')}</Status>}
        {notice && (
          <Status tone={notice.tone} className="mt-1">
            {notice.text}
          </Status>
        )}
      </div>

      {showResults && state.results.length > 0 && (
        <>
          <SectionTitle>{t('search.results')}</SectionTitle>
          <ul className="flex flex-col gap-2" data-testid="search-results" aria-busy={state.status === 'loading'}>
            {state.results.map((place, i) => (
              <ResultRow
                key={place.id}
                index={i}
                place={place}
                subtitle={placeSubtitle(place, lang, away)}
                mode={mode}
                saveOpen={openSave === place.id}
                onGo={() => (mode ? pick(place) : plan(place))}
                onToggleSave={() => setOpenSave(openSave === place.id ? null : place.id)}
                onSave={(as) => save(place, as)}
              />
            ))}
          </ul>
        </>
      )}

      {!mode && text.trim().length === 0 && quick.length > 0 && (
        <>
          <SectionTitle>{t('search.quick')}</SectionTitle>
          <ul className="flex flex-col gap-2">
            {quick.map(({ place, tag }, i) => (
              <li key={`${place.id}:${i}`}>
                <button
                  type="button"
                  onClick={() => plan(place)}
                  aria-label={t('search.goAria', { name: place.name })}
                  className="flex w-full items-center gap-3 rounded-[6px] bg-surface p-3 text-left cursor-pointer hover:bg-surface-light"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] tracking-[-0.15px] text-text">{place.name}</span>
                    <span className="block truncate text-[13px] tracking-[-0.13px] text-text-dim mt-0.5">{tag}</span>
                  </span>
                  <span aria-hidden="true" className="text-[15px] text-text-dim">
                    {t('search.go')} ›
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="mt-6 text-[11px] tracking-[-0.11px] text-text-dim">{t('search.credit')}</p>
    </div>
  );
}

interface ResultRowProps {
  index: number;
  place: Place;
  subtitle: string;
  mode: SaveMode | null;
  saveOpen: boolean;
  onGo(): void;
  onToggleSave(): void;
  onSave(as: SaveMode): void;
}

function ResultRow({ index, place, subtitle, mode, saveOpen, onGo, onToggleSave, onSave }: ResultRowProps) {
  const { t } = usePhone();
  const panelId = `save-${index}`;
  return (
    <li className="rounded-[6px] bg-surface" data-testid={`result-${index}`} data-name={place.name}>
      <div className="flex items-center gap-2 p-3">
        <button
          type="button"
          onClick={onGo}
          aria-label={mode ? t('search.pickAria', { name: place.name }) : t('search.goAria', { name: place.name })}
          className="min-w-0 flex-1 text-left cursor-pointer"
          data-testid={`result-go-${index}`}
        >
          <span className="block truncate text-[15px] tracking-[-0.15px] text-text">{place.name}</span>
          {subtitle && <span className="block truncate text-[13px] tracking-[-0.13px] text-text-dim mt-0.5">{subtitle}</span>}
        </button>
        <KindBadge kind={place.kind} />
        {!mode && (
          <Button
            size="sm"
            variant="secondary"
            onClick={onToggleSave}
            aria-expanded={saveOpen}
            aria-controls={panelId}
            aria-label={t('search.saveAria', { name: place.name })}
            data-testid={`result-save-${index}`}
          >
            {t('search.save')}
          </Button>
        )}
      </div>
      {saveOpen && (
        <div id={panelId} className="flex flex-wrap gap-2 px-3 pb-3">
          {(['home', 'work', 'favourite'] as const).map((as) => (
            <Button key={as} size="sm" variant="default" onClick={() => onSave(as)} data-testid={`save-as-${as}`} className="border border-border">
              {t(`search.saveAs.${as}`)}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}
