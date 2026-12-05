// Update dates of the data Routex ships or relies on (ISO yyyy-mm-dd), credited on the HUD boot
// card (S12 `boot`, `{tmbDate}`) and the phone Licences screen (F09; the TMB terms ask for the
// source and the date of last update). Literals, so the client bundle does not pull in the data
// files; tests/unit/data/data-dates.test.ts fails when they drift from the data's metadata, so
// rerunning `npm run data:tmb` / `data:fgc` / `data:osm` without updating them is caught.
import type { Lang } from '../../shared/types';

export const DATA_DATES = {
  /** TMB static data: server/data/stations.json `meta.tmb.dataDate` (the Transit `DATA` field). */
  tmb: '2026-12-03',
  /** FGC static GTFS build: server/data/fgc-patterns.json `meta.builtAt` (date part). */
  fgc: '2026-12-04',
  /** OpenStreetMap extract for the FGC exits: server/data/osm-exits.json `meta.osmBase` (date part). */
  osm: '2026-12-05',
} as const;

/** `dd/mm/yyyy` (ES) or `yyyy-mm-dd` (EN), as on the HUD (data-sources splash note). */
export function formatDataDate(iso: string, lang: Lang): string {
  if (lang === 'en') return iso;
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
