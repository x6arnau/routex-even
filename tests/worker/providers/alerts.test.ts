// Service alerts → ServiceAlert[] (testing §3.1, api-contract §8.1): the ATM JSON mapping
// (`TMB_1.<code>.<n>` → L<n>, stops, bus/tram dropped), FGC GTFS-RT alert decoding through the
// hand-written reader (the recorded capture and synthetic feeds), severity, language, periods,
// sorting and the goldens of the recorded samples.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { alertSeverity, currentPeriod, pickText, plainText, toServiceAlerts, type FeedAlert } from '../../../server/lib/alerts';
import { stationIndex } from '../../../server/lib/data';
import { decodeFeed, sanitizeFeed } from '../../../server/lib/gtfs-rt';
import { mapAtmAlerts, tmbMetroLines, tmbStopLine, type AtmFeedJson } from '../../../server/providers/atm-alerts';
import { mapFgcAlerts, selectorLines } from '../../../server/providers/fgc-alerts';
import { serializeGolden } from '../golden';
import { alertFeed } from '../pbf-writer';
import { fgcBytes, fgcMeta } from '../realtime-fixtures';

const atmSample = JSON.parse(new TextDecoder().decode(readFileSync(new URL('../../fixtures/atm/alerts-sample.json', import.meta.url)))) as AtmFeedJson;
const atmMeta = JSON.parse(new TextDecoder().decode(readFileSync(new URL('../../fixtures/atm/alerts-sample.meta.json', import.meta.url)))) as { capturedAt: string };
const ATM_AT = Date.parse(atmMeta.capturedAt);
const FGC_AT = Date.parse(fgcMeta<{ capturedAt: string }>('alerts-sample.meta.json').capturedAt);

describe('ATM / T-mobilitat alerts (JSON)', () => {
  it('maps TMB metro route ids to v1 lines by TMB line code', () => {
    expect(tmbMetroLines('TMB_1.1.1')).toEqual(['L1']);
    expect(tmbMetroLines('TMB_1.5.1')).toEqual(['L5']);
    expect(tmbMetroLines('TMB_1.11.1')).toEqual(['L11']);
    expect(tmbMetroLines('TMB_1.91.1')).toEqual(['L9S']);
    expect(tmbMetroLines('TMB_1.94.1')).toEqual(['L9N']);
    expect(tmbMetroLines('TMB_1.101.2')).toEqual(['L10S']);
    expect(tmbMetroLines('TMB_1.104.1')).toEqual(['L10N']);
    expect(tmbMetroLines('TMB_1.9.1')).toEqual(['L9N', 'L9S']);
    // Bus, tram, the funicular (99) and junk are not v1 metro lines.
    for (const id of ['TMB_2.212.2997', 'TBX_1', 'TMB_1.99.1', 'TMB_1.6.1', 'L5', '', undefined]) expect(tmbMetroLines(id)).toEqual([]);
  });

  it('maps a TMB_1 stop id (CODI_ESTACIO) to its line through the station index', () => {
    expect(tmbStopLine('TMB_1.517', stationIndex)).toBe('L5');
    expect(tmbStopLine('TMB_1.523', stationIndex)).toBe('L5');
    expect(tmbStopLine('TMB_1.216', stationIndex)).toBe('L2');
    expect(tmbStopLine('TMB_1.9999', stationIndex)).toBeUndefined();
    expect(tmbStopLine('TMB_2.1234', stationIndex)).toBeUndefined();
  });

  it('keeps only the TMB metro alert of the recorded sample (bus and tram dropped)', () => {
    const alerts = mapAtmAlerts(atmSample);
    expect(alerts.map((a) => a.id)).toEqual(['atm-alerts:216313']);
    const [a] = alerts;
    expect(a.lines).toEqual(['L1', 'L5']);
    expect(a.source).toBe('atm-alerts');
    expect(a.severity).toBe('info'); // OTHER_EFFECT, no severity_level
    expect(a.periods).toEqual([{ from: 1777256100_000, to: 1806188460_000 }]);
    expect(a.url).toBeUndefined(); // "url": {} in the feed
  });

  it('a stop-only metro alert gets the line of its station code; an empty header is dropped', () => {
    const feed: AtmFeedJson = {
      entity: [
        { id: 's1', alert: { informed_entity: [{ stop_id: 'TMB_1.523' }], effect: 'NO_SERVICE', header_text: { translation: [{ language: 'es', text: 'Estación cerrada' }] } } },
        { id: 's2', alert: { informed_entity: [{ route_id: 'TMB_1.3.1' }], header_text: { translation: [] } } },
        { id: 's3', is_deleted: true, alert: { informed_entity: [{ route_id: 'TMB_1.3.1' }], header_text: { translation: [{ text: 'x' }] } } },
      ],
    };
    const alerts = mapAtmAlerts(feed);
    expect(alerts.map((a) => [a.id, a.lines, a.severity])).toEqual([['atm-alerts:s1', ['L5'], 'severe']]);
  });

  it.each(['es', 'en'] as const)('golden expected/alerts/atm-sample.%s.json (at capture time)', async (lang) => {
    const data = toServiceAlerts(mapAtmAlerts(atmSample), [], lang, ATM_AT);
    expect(data).toHaveLength(1);
    expect(data[0].header).toBe(lang === 'es' ? 'Enlace cerrado' : 'Closed transfer');
    await expect(serializeGolden({ data, source: 'atm-alerts', fetchedAt: ATM_AT })).toMatchFileSnapshot(`../../fixtures/expected/alerts/atm-sample.${lang}.json`);
  });
});

describe('FGC GTFS-RT alerts (protobuf)', () => {
  it('decodes the recorded capture: 45 stop-only per-train notes, none on a v1 line', () => {
    const s = sanitizeFeed(fgcBytes('alerts-sample.pb'), Math.floor(FGC_AT / 1000));
    expect(s).not.toBeNull();
    expect(s!.prefixBytes).toBe(0);
    const entities = s!.feed.entities.filter((e) => e.alert);
    expect(entities).toHaveLength(45);
    expect(entities.every((e) => e.alert!.informedEntities.every((i) => !!i.stopId && !i.routeId))).toBe(true);
    expect(entities[0].alert!.headerText[0]).toEqual({ text: expect.any(String), language: 'ca' });
    expect(mapFgcAlerts(s!.feed)).toEqual([]);
  });

  it('route_id → line via the static routes table; S/R lines dropped; stop-only only at v1-only stations; agency-only → every FGC v1 line', () => {
    expect(selectorLines({ routeId: 'L6' })).toEqual(['L6']);
    expect(selectorLines({ routeId: 'L12' })).toEqual(['L12']);
    expect(selectorLines({ routeId: 'S1' })).toEqual([]);
    expect(selectorLines({ routeId: 'R5' })).toEqual([]);
    expect(selectorLines({ stopId: 'PD' })).toEqual(['L7']); // Pàdua: L7 only
    expect(selectorLines({ stopId: 'RE1' })).toEqual(['L12']); // platform → its station
    expect(selectorLines({ stopId: 'PE' })).toEqual([]); // Pl. Espanya: L8 + S/R → ambiguous
    expect(selectorLines({ stopId: 'SR' })).toEqual([]); // Sarrià: L6, L12, S1, S2
    expect(selectorLines({ agencyId: 'FGC' })).toEqual(['L6', 'L7', 'L8', 'L12']);
    expect(selectorLines({})).toEqual([]);
  });

  const T = 1_796_460_000;
  const synthetic = () =>
    decodeFeed(
      alertFeed(T, [
        {
          id: 'A1',
          routeIds: ['L6', 'S1'],
          periods: [{ start: T - 3600, end: T + 7200 }],
          effect: 1, // NO_SERVICE
          header: [['ca', 'L6: <b>servei interromput</b>'], ['es', 'L6: servicio&nbsp;interrumpido']],
          description: [['ca', 'Entre <br/>Gràcia i Sarrià.']],
          url: 'https://www.fgc.cat/avisos',
        },
        { id: 'A2', routeIds: ['L7'], effect: 4, severity: 2, header: [['ca', 'Obres a Pàdua']] }, // INFO wins over DETOUR
        { id: 'A3', routeIds: ['R5'], effect: 1, header: [['ca', 'R5 tallada']] },
        { id: 'A4', stopIds: ['PD'], effect: 6, header: [['en', 'Lift closed'], ['ca', 'Ascensor tancat']] },
        { id: 'A5', routeIds: ['L8'], header: [['ca', 'Esdeveniment']], deleted: true },
        { id: 'A6', routeIds: ['L12'], periods: [{ start: T + 2 * 86_400 }], header: [['ca', 'Futur']], url: 'javascript:alert(1)' },
      ]),
    );

  it('decodes synthetic alerts: lines, severity, periods, translations, HTML stripped, unsafe URLs dropped', () => {
    const alerts = mapFgcAlerts(synthetic());
    expect(alerts.map((a) => a.id)).toEqual(['fgc-gtfsrt:A1', 'fgc-gtfsrt:A2', 'fgc-gtfsrt:A4', 'fgc-gtfsrt:A6']);
    const [a1, a2, a4, a6] = alerts;
    expect(a1.lines).toEqual(['L6']);
    expect(a1.severity).toBe('severe');
    expect(a1.url).toBe('https://www.fgc.cat/avisos');
    expect(a1.periods).toEqual([{ from: (T - 3600) * 1000, to: (T + 7200) * 1000 }]);
    expect(a2.severity).toBe('info');
    expect(a4.lines).toEqual(['L7']);
    expect(a4.severity).toBe('warning'); // MODIFIED_SERVICE
    expect(a6.url).toBeUndefined();

    const now = T * 1000;
    const es = toServiceAlerts(alerts, [], 'es', now);
    // A6 starts in 2 days: outside the 24 h window. Severe first.
    expect(es.map((a) => a.id)).toEqual(['fgc-gtfsrt:A1', 'fgc-gtfsrt:A4', 'fgc-gtfsrt:A2']);
    expect(es[0]).toMatchObject({ header: 'L6: servicio interrumpido', description: 'Entre Gràcia i Sarrià.', activeFrom: (T - 3600) * 1000, activeTo: (T + 7200) * 1000, source: 'fgc-gtfsrt' });
    const en = toServiceAlerts(alerts, ['L7'], 'en', now);
    expect(en.map((a) => [a.id, a.header])).toEqual([
      ['fgc-gtfsrt:A4', 'Lift closed'],
      ['fgc-gtfsrt:A2', 'Obres a Pàdua'], // no es/en: ca
    ]);
    // After the end of A1's period it is gone.
    expect(toServiceAlerts(alerts, ['L6'], 'es', (T + 7201) * 1000)).toEqual([]);
  });
});

describe('alert normalization (server/lib/alerts.ts)', () => {
  it('severity: severity_level first, else the effect', () => {
    expect(alertSeverity('SEVERE', 'DETOUR')).toBe('severe');
    expect(alertSeverity(3, undefined)).toBe('warning');
    expect(alertSeverity(1, 'NO_SERVICE')).toBe('severe'); // UNKNOWN_SEVERITY → by effect
    expect(alertSeverity(undefined, 'REDUCED_SERVICE')).toBe('warning');
    expect(alertSeverity(undefined, 3)).toBe('warning'); // SIGNIFICANT_DELAYS
    expect(alertSeverity(undefined, 'DETOUR')).toBe('warning');
    expect(alertSeverity(undefined, 'MODIFIED_SERVICE')).toBe('warning');
    expect(alertSeverity(undefined, 'OTHER_EFFECT')).toBe('info');
    expect(alertSeverity(undefined, 'ACCESSIBILITY_ISSUE')).toBe('info');
    expect(alertSeverity(undefined, undefined)).toBe('info');
  });

  it('text: requested language → ca (ATM `cat`) → es → first; HTML and whitespace cleaned', () => {
    const list = [
      { language: 'cat', text: 'Enllaç tancat' },
      { language: 'es', text: 'Enlace cerrado' },
    ];
    expect(pickText(list, 'en')).toBe('Enllaç tancat');
    expect(pickText(list, 'es')).toBe('Enlace cerrado');
    expect(pickText([{ text: 'Only one' }], 'es')).toBe('Only one');
    expect(pickText([], 'es')).toBe('');
    expect(plainText('<p>Línea&nbsp;L4:</p>\n\n<b>frecuencia</b> &amp; obras &#8211; ok')).toBe('Línea L4: frecuencia & obras – ok');
  });

  it('period: the current one, else the next one; ended → null; none = always', () => {
    const p = [
      { from: 1000, to: 2000 },
      { from: 5000, to: null },
    ];
    expect(currentPeriod(p, 1500)).toEqual({ from: 1000, to: 2000 });
    expect(currentPeriod(p, 3000)).toEqual({ from: 5000, to: null });
    expect(currentPeriod([{ from: 1000, to: 2000 }], 2500)).toBeNull();
    expect(currentPeriod([], 0)).toEqual({ from: null, to: null });
  });

  it('dedupes by id and filters by line', () => {
    const a: FeedAlert = { id: 'x:1', source: 'atm-alerts', lines: ['L3'], periods: [], severity: 'info', header: [{ text: 'h' }], description: [] };
    expect(toServiceAlerts([a, { ...a }], [], 'es', 0)).toHaveLength(1);
    expect(toServiceAlerts([a], ['L5'], 'es', 0)).toHaveLength(0);
  });
});
