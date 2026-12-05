// Settings dev panel (dev builds only; settings.tsx lazy-loads it behind import.meta.env.DEV).
// Mirrors the dev URL params (testing §4.1) so they also work in the QR sideload, where the URL
// is fixed: the values are saved under `routex.devParams` and merged under the URL's at the next
// launch (params.ts effectiveDevSearch, used by the glasses harness and the phone dev hooks).
// "Save and reload" applies them; "Clear" removes them.
import { Button } from 'even-toolkit/web';
import { useMemo, useState } from 'react';
import { usePhone } from '../phone/context';
import { devSearch, saveDevSearch, storedDevSearch } from './param-store';
import { PANEL_PARAMS, panelExtra, panelQuery } from './params';
import { DEV_SENTINEL } from './sentinel';

export const DEV_PANEL_MARKER = DEV_SENTINEL;

const HINTS: Partial<Record<(typeof PANEL_PARAMS)[number], string>> = {
  scenario: 'espanya-sagrada, ft3-gracia, ft5…',
  mockGps: 'none | static | route | <trace>',
  speed: '1 (0 = frozen)',
  fixtures: 'client | off',
  geocode: 'fixtures | live',
  seedPlaces: 'demo | none',
  seedJourney: 'onboard-l5, transfer-diagonal…',
  checkpoint: 'route-options, ON_BOARD…',
  lang: 'es | en',
  fail: 'plan:UPSTREAM_ERROR, icgc:OFFLINE…',
  gpsGap: '<from>-<to> s, e.g. 60-120',
  offroute: 'metres into the walk',
  offrouteHold: '40 (m)',
  reverse: 'metres before turning',
  walkSpeed: '1.3 (m/s)',
  seed: '1',
  hold: 'plan, walk…',
  alerts: 'demo',
  tiles: 'fixtures | live',
  sysExitAfter: 's after ready',
  heading: 'off',
  images: 'on | off | fail',
  imagesFailN: 'fail only the first N sends',
  imageProbeS: '60 (first probe wait, s)',
  imageHealth: 'ignore',
  overviewReturn: 'off (S5 never auto-returns)',
  preferLift: '1',
  phoneRoute: 'search | places | route | settings | licences',
};

export default function DevPanel() {
  const { store } = usePhone();
  const initial = useMemo(() => new URLSearchParams(storedDevSearch(store) ?? ''), [store]);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(PANEL_PARAMS.map((k) => [k, initial.get(k) ?? ''])));
  // Stored keys without a field of their own stay here, editable, and are kept on save.
  const [extra, setExtra] = useState(() => panelExtra(initial.toString()));
  const [saved, setSaved] = useState(false);
  const query = panelQuery(values, extra);

  return (
    <section aria-labelledby="dev-panel-title" className="mt-8 rounded-[6px] border border-dashed border-text-dim p-3" data-testid="dev-panel">
      <h2 id="dev-panel-title" className="text-[17px] tracking-[-0.17px]">
        Dev panel (dev builds only)
      </h2>
      <p className="mt-1 text-[13px] tracking-[-0.13px] text-text-dim">
        Saved params apply at the next launch, under the URL's (QR sideload). Effective now: <code className="break-all">{devSearch(store) || '(none)'}</code>
      </p>
      <div className="mt-3 grid grid-cols-1 gap-2">
        {PANEL_PARAMS.map((name) => (
          <label key={name} className="flex items-center gap-2">
            <span className="w-28 shrink-0 text-[13px] tracking-[-0.13px] text-text">{name}</span>
            <input
              className="h-9 min-w-0 flex-1 rounded-[6px] bg-input-bg px-3 text-[15px] text-text outline-none placeholder:text-text-dim"
              value={values[name]}
              placeholder={HINTS[name] ?? ''}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                setSaved(false);
                setValues({ ...values, [name]: e.target.value });
              }}
            />
          </label>
        ))}
        <label className="flex items-center gap-2">
          <span className="w-28 shrink-0 text-[13px] tracking-[-0.13px] text-text">Other params</span>
          <input
            className="h-9 min-w-0 flex-1 rounded-[6px] bg-input-bg px-3 text-[15px] text-text outline-none placeholder:text-text-dim"
            value={extra}
            placeholder="a=1&b=2"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-testid="dev-extra"
            onChange={(e) => {
              setSaved(false);
              setExtra(e.target.value);
            }}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => {
            saveDevSearch(store, query);
            setSaved(true);
            window.location.reload();
          }}
        >
          Save and reload
        </Button>
        <Button
          size="sm"
          variant="default"
          className="border border-border"
          onClick={() => {
            saveDevSearch(store, '');
            setValues(Object.fromEntries(PANEL_PARAMS.map((k) => [k, ''])));
            setExtra('');
            setSaved(true);
          }}
        >
          Clear
        </Button>
      </div>
      {saved && (
        <p role="status" className="mt-2 text-[13px] tracking-[-0.13px] text-text-dim">
          Saved.
        </p>
      )}
    </section>
  );
}
