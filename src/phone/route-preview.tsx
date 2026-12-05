// Phone RoutePreview (F02 on the phone, architecture §2.1): mirrors the glasses journey through
// the phone-bus snapshot. PLANNING → loading card (Cancel = the S3 double-tap); READY → up to 3
// itinerary cards (time, lines, walk, changes, departure, service alerts, source credit) with
// "Start on glasses" (phone bus `choose` → engine routeChosen, the same as a click on S3); an
// active journey → its state and "End route" (confirm dialog → menu item 5). The glasses stay the
// source of truth: the phone only shows what the runtime published.
import { Button, Card, ConfirmDialog, Loading } from 'even-toolkit/web';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { Itinerary } from '../../shared/types';
import { formatClock } from '../i18n/format';
import type { PhoneKey } from '../i18n/phone';
import type { JourneySnapshot } from '../store/phone-bus';
import { useJourney, usePhone } from './context';
import { REJECT_KEY } from './search';
import { LineBadge, onRadioGroupKeyDown, radioTabIndex, ScreenTitle, Status } from './ui';

const ACTIVE = new Set(['WALK', 'REROUTING', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'EXITING', 'PAUSED']);

function placeName(s: JourneySnapshot): string {
  return s.destination?.name || s.destination?.label || '';
}

export function RoutePreviewScreen() {
  const { t } = usePhone();
  const journey = useJourney();
  const navigate = useNavigate();
  const place = placeName(journey);

  let body: ReactNode;
  if (journey.glasses === 'unavailable') {
    body = <GlassesNotice />;
  } else if (journey.state === 'PLANNING' || journey.waitingForFix) {
    body = <Planning place={place} waitingForFix={!!journey.waitingForFix} />;
  } else if (journey.state === 'READY' && journey.options?.length) {
    body = <Options snapshot={journey} />;
  } else if (journey.state && ACTIVE.has(journey.state)) {
    body = <Active snapshot={journey} />;
  } else if (journey.state === 'ARRIVED') {
    body = (
      <Card>
        <p className="text-[15px] tracking-[-0.15px]">{t('route.arrived', { place })}</p>
      </Card>
    );
  } else if (journey.state === 'IDLE' && journey.error && journey.destination) {
    body = <PlanError snapshot={journey} />;
  } else {
    body = (
      <Card className="flex flex-col items-start gap-3">
        <p className="text-[17px] tracking-[-0.17px]">{t('route.empty')}</p>
        <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('route.emptyHint')}</p>
        <Button onClick={() => navigate('/search')}>{t('route.toSearch')}</Button>
      </Card>
    );
  }

  return (
    <div className="px-3 pb-8">
      <ScreenTitle title={journey.state === 'READY' && place ? t('route.optionsTo', { place }) : t('route.title')} />
      {journey.glasses === 'connecting' && <Status className="mb-2">{t('glasses.connecting')}</Status>}
      {body}
    </div>
  );
}

function GlassesNotice() {
  const { t } = usePhone();
  return (
    <Card>
      <Status tone="error">{t('glasses.unavailable')}</Status>
    </Card>
  );
}

function Planning({ place, waitingForFix }: { place: string; waitingForFix: boolean }) {
  const { t, send } = usePhone();
  return (
    <Card className="flex flex-col gap-3" aria-busy="true">
      <div className="flex items-center gap-3">
        <Loading size={24} />
        <Status className="flex-1 text-[15px]">{waitingForFix ? t('route.waitingFix') : t('route.planning', { place })}</Status>
      </div>
      <div>
        <Button variant="default" size="sm" className="border border-border" onClick={() => send({ type: 'cancel' })}>
          {t('route.cancel')}
        </Button>
      </div>
    </Card>
  );
}

function walkMinutes(it: Itinerary): number {
  return Math.round(it.legs.filter((l) => l.mode === 'WALK').reduce((s, l) => s + (l.end - l.start), 0) / 60_000);
}

function changesKey(n: number): PhoneKey {
  return n === 0 ? 'route.changes.zero' : n === 1 ? 'route.changes.one' : 'route.changes.other';
}

function Options({ snapshot }: { snapshot: JourneySnapshot }) {
  const { t, send } = usePhone();
  const options = snapshot.options ?? [];
  const [chosen, setChosen] = useState(options[0]?.id ?? '');
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!options.some((o) => o.id === chosen)) setChosen(options[0]?.id ?? '');
  }, [options, chosen]);
  const source: PhoneKey = snapshot.planSource === 'transitous' ? 'route.source.transitous' : snapshot.planSource === 'merged' ? 'route.source.merged' : 'route.source.tmb';

  const start = () => {
    const r = send({ type: 'choose', itineraryId: chosen });
    if (!r.ok) setNotice(t(REJECT_KEY[r.reason]));
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label={t('route.title')}
        className="flex flex-col gap-2"
        data-testid="route-options"
        onKeyDown={(e) => onRadioGroupKeyDown(e, options.map((o) => o.id), options.findIndex((o) => o.id === chosen), setChosen)}
      >
        {options.map((it, i) => {
          const selected = it.id === chosen;
          const lines = it.legs.filter((l) => l.mode === 'SUBWAY' && l.line).map((l) => l.line!);
          const alerted = (snapshot.serviceAlerts ?? []).filter((a) => a.lines.some((l) => lines.includes(l)));
          const alertLines = [...new Set(alerted.flatMap((a) => a.lines.filter((l) => lines.includes(l))))];
          return (
            <button
              key={it.id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={radioTabIndex(i, options.findIndex((o) => o.id === chosen))}
              aria-label={t('route.choose', { n: i + 1 })}
              onClick={() => setChosen(it.id)}
              data-testid={`option-${i}`}
              className={`w-full text-left rounded-[6px] bg-surface p-4 cursor-pointer border-2 ${selected ? 'border-accent' : 'border-transparent'}`}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] tracking-[-0.13px] text-text-dim">{t('route.option', { n: i + 1 })}</span>
                <span className="text-[24px] tracking-[-0.72px] text-text">{t('route.minutes', { n: Math.round(it.durationS / 60) })}</span>
              </span>
              <span className="mt-2 flex flex-wrap items-center gap-1.5">
                {lines.length ? (
                  lines.map((l, j) => (
                    <span key={`${l}:${j}`} className="inline-flex items-center gap-1.5">
                      {j > 0 && (
                        <span aria-hidden="true" className="text-text-dim">
                          »
                        </span>
                      )}
                      <LineBadge line={l} />
                    </span>
                  ))
                ) : (
                  <span className="text-[15px] tracking-[-0.15px] text-text">{t('route.walkOnly')}</span>
                )}
              </span>
              <span className="mt-2 block text-[13px] tracking-[-0.13px] text-text-dim">
                {[t('route.walk', { n: walkMinutes(it) }), t(changesKey(it.transfers), { n: it.transfers }), t('route.leave', { time: formatClock(it.departure) }), t('route.arrive', { time: formatClock(it.arrival) })].join(' · ')}
              </span>
              {alertLines.length > 0 && <span className="mt-2 block text-[13px] tracking-[-0.13px] text-negative">⚠ {t('route.alert', { lines: alertLines.join(', ') })}</span>}
            </button>
          );
        })}
      </div>
      {snapshot.alertsUnavailable && (
        <span className="block text-[13px] tracking-[-0.13px] text-text-dim" data-testid="alerts-unavailable">
          {t('route.alertsUnavailable')}
        </span>
      )}
      {notice && <Status tone="error">{notice}</Status>}
      <Button onClick={start} disabled={!chosen} data-testid="route-start">
        {t('route.start')}
      </Button>
      <Button variant="default" className="border border-border" onClick={() => send({ type: 'cancel' })}>
        {t('route.cancel')}
      </Button>
      {/* Source and update time, as the HUD S3 detail line (TMB terms; data-sources §Attribution). */}
      <p className="text-[11px] tracking-[-0.11px] text-text-dim" data-testid="route-source">
        {t(source, { time: formatClock(snapshot.planFetchedAt ?? Date.now()) })}
      </p>
    </div>
  );
}

function Active({ snapshot }: { snapshot: JourneySnapshot }) {
  const { t, send } = usePhone();
  const [confirm, setConfirm] = useState(false);
  const stateKey = `route.state.${snapshot.state}` as PhoneKey;
  return (
    <Card className="flex flex-col gap-3" data-testid="route-active">
      <p className="text-[17px] tracking-[-0.17px]">{t('route.active', { place: placeName(snapshot) })}</p>
      <Status tone="ok">{t(stateKey)}</Status>
      <p className="text-[13px] tracking-[-0.13px] text-text-dim">{t('route.activeHint')}</p>
      <div>
        <Button variant="danger" className="border border-border" onClick={() => setConfirm(true)}>
          {t('route.end')}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          send({ type: 'end' });
        }}
        title={t('route.endTitle')}
        description={t('route.endBody')}
        confirmLabel={t('route.end')}
        cancelLabel={t('route.endKeep')}
        variant="danger"
      />
    </Card>
  );
}

function PlanError({ snapshot }: { snapshot: JourneySnapshot }) {
  const { t, send } = usePhone();
  const place = placeName(snapshot);
  const code = snapshot.error ?? 'INTERNAL';
  const key: PhoneKey | null = code === 'NO_ROUTES' || code === 'NOT_FOUND' ? 'route.error.NO_ROUTES' : code === 'OUT_OF_AREA' ? 'route.error.OUT_OF_AREA' : code === 'OFFLINE' ? 'route.error.OFFLINE' : null;
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Card className="flex flex-col items-start gap-3">
      <Status tone="error">{key ? t(key, { place }) : t('route.error.generic', { code })}</Status>
      {notice && <Status tone="error">{notice}</Status>}
      <Button
        onClick={() => {
          if (!snapshot.destination) return;
          const r = send({ type: 'plan', place: snapshot.destination });
          if (!r.ok) setNotice(t(REJECT_KEY[r.reason]));
        }}
      >
        {t('route.retry')}
      </Button>
    </Card>
  );
}
