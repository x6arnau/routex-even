// Phone Places (F12): Home, Work, up to 8 favourites and the last 10 recents, the same lists the
// glasses show on S1 → S2 (store/places.ts, shared store). Set / Change opens the Search screen as
// a picker (`/search?save=…`); Remove and Clear write the store and tell the glasses runtime
// (`placesChanged`), so S2 is rebuilt at once. Tapping a place plans a route to it.
import { Button } from 'even-toolkit/web';
import { useNavigate } from 'react-router';
import type { Place } from '../../shared/types';
import { clearRecents, clearSlot, MAX_FAVOURITES, removeFavourite, removeRecent, type SavedSlot } from '../store/places';
import { useState } from 'react';
import { usePhone } from './context';
import { REJECT_KEY } from './search';
import { placeSubtitle, ScreenTitle, SectionTitle, Status } from './ui';

export function PlacesScreen() {
  const { t, store, places, recents, placesChanged, send } = usePhone();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<string | null>(null);

  const plan = (place: Place) => {
    const r = send({ type: 'plan', place });
    if (r.ok) navigate('/route');
    else setNotice(t(REJECT_KEY[r.reason]));
  };

  const slot = (which: SavedSlot) => {
    const place = places[which];
    const name = t(which === 'home' ? 'places.home' : 'places.work');
    return (
      <li className="flex items-center gap-2 bg-surface rounded-[6px] p-3" data-testid={`slot-${which}`}>
        {place ? (
          <button type="button" onClick={() => plan(place)} aria-label={t('search.goAria', { name: `${name}: ${place.name}` })} className="min-w-0 flex-1 text-left cursor-pointer">
            <span className="block text-[13px] tracking-[-0.13px] text-text-dim">{name}</span>
            <span className="block truncate text-[15px] tracking-[-0.15px] text-text mt-0.5">{place.name}</span>
          </button>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] tracking-[-0.13px] text-text-dim">{name}</span>
            <span className="block text-[15px] tracking-[-0.15px] text-text-dim mt-0.5">{t('places.notSet')}</span>
          </span>
        )}
        <Button size="sm" variant="secondary" onClick={() => navigate(`/search?save=${which}`)} aria-label={t(place ? 'places.changeAria' : 'places.setAria', { slot: name })} data-testid={`set-${which}`}>
          {t(place ? 'places.change' : 'places.set')}
        </Button>
        {place && (
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              clearSlot(store, which);
              placesChanged();
            }}
            aria-label={t('places.removeAria', { name })}
          >
            {t('places.remove')}
          </Button>
        )}
      </li>
    );
  };

  return (
    <div className="px-3 pb-8">
      <ScreenTitle title={t('places.title')} subtitle={t('places.subtitle')} />
      {notice && <Status tone="error">{notice}</Status>}
      <ul className="flex flex-col gap-2">
        {slot('home')}
        {slot('work')}
      </ul>

      <SectionTitle
        action={
          places.favourites.length < MAX_FAVOURITES ? (
            <Button size="sm" variant="highlight" onClick={() => navigate('/search?save=favourite')} data-testid="add-favourite">
              {t('places.addFavourite')}
            </Button>
          ) : undefined
        }
      >
        {t('places.favourites', { n: places.favourites.length })}
      </SectionTitle>
      {places.favourites.length === 0 ? (
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('places.noFavourites')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="favourites">
          {places.favourites.map((p) => (
            <PlaceRow
              key={p.id}
              place={p}
              onGo={() => plan(p)}
              onRemove={() => {
                removeFavourite(store, p.id);
                placesChanged();
              }}
            />
          ))}
        </ul>
      )}

      <SectionTitle
        action={
          recents.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                clearRecents(store);
                placesChanged();
              }}
            >
              {t('places.clearRecents')}
            </Button>
          ) : undefined
        }
      >
        {t('places.recents')}
      </SectionTitle>
      {recents.length === 0 ? (
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('places.noRecents')}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="recents">
          {recents.map((p) => (
            <PlaceRow
              key={p.id}
              place={p}
              onGo={() => plan(p)}
              onRemove={() => {
                removeRecent(store, p.id);
                placesChanged();
              }}
            />
          ))}
        </ul>
      )}
      <p className="mt-6 text-[11px] tracking-[-0.11px] text-text-dim">{t('places.stored')}</p>
    </div>
  );
}

function PlaceRow({ place, onGo, onRemove }: { place: Place; onGo(): void; onRemove(): void }) {
  const { t, lang } = usePhone();
  const sub = placeSubtitle({ ...place, distanceM: undefined }, lang, (d) => d);
  return (
    <li className="flex items-center gap-2 bg-surface rounded-[6px] p-3">
      <button type="button" onClick={onGo} aria-label={t('search.goAria', { name: place.name })} className="min-w-0 flex-1 text-left cursor-pointer">
        <span className="block truncate text-[15px] tracking-[-0.15px] text-text">{place.name}</span>
        {sub && <span className="block truncate text-[13px] tracking-[-0.13px] text-text-dim mt-0.5">{sub}</span>}
      </button>
      <Button size="sm" variant="danger" onClick={onRemove} aria-label={t('places.removeAria', { name: place.name })}>
        {t('places.remove')}
      </Button>
    </li>
  );
}
