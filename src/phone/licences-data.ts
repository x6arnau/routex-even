// Licences screen content (F09; data-sources "Phone: Licences screen", NOTICE). One entry per
// provider Routex v1 uses, with the wording the source's terms ask for (source, licence, update
// date, "adapted") and a link. The `{tmbDate}` / `{fgcDate}` / `{osmDate}` placeholders come from
// DATA_DATES (src/data/data-dates.ts, checked against the data files' metadata). Tests check every NOTICE provider is here.
import type { Lang } from '../../shared/types';
import { DATA_DATES, formatDataDate } from '../data/data-dates';

export { DATA_DATES, formatDataDate };

export interface LicenceEntry {
  id: string;
  /** Provider name (not translated). */
  name: string;
  text: Record<Lang, string>;
  links: Array<{ href: string; label: string }>;
}

export const LICENCE_ENTRIES: readonly LicenceEntry[] = [
  {
    id: 'tmb',
    name: 'TMB',
    text: {
      en: 'Source: Transports Metropolitans de Barcelona (TMB). Last updated: {tmbDate}. Reformatted for display; content not altered.',
      es: 'Fuente: Transports Metropolitans de Barcelona (TMB). Última actualización: {tmbDate}. Formato adaptado; contenido sin alterar.',
    },
    links: [{ href: 'https://developer.tmb.cat', label: 'developer.tmb.cat' }],
  },
  {
    id: 'fgc',
    name: 'FGC',
    text: {
      en: 'Source: Ferrocarrils de la Generalitat de Catalunya (FGC), CC BY 4.0. Last updated: {fgcDate}. Adapted (filtered and reformatted).',
      es: 'Fuente: Ferrocarrils de la Generalitat de Catalunya (FGC), CC BY 4.0. Última actualización: {fgcDate}. Adaptado (filtrado y reformateado).',
    },
    links: [
      { href: 'https://dadesobertes.fgc.cat', label: 'dadesobertes.fgc.cat' },
      { href: 'https://creativecommons.org/licenses/by/4.0/', label: 'CC BY 4.0' },
    ],
  },
  {
    id: 'atm',
    name: 'ATM / T-mobilitat',
    text: {
      en: 'Source: Autoritat del Transport Metropolità (ATM), T-mobilitat open data. Last updated: time of each request.',
      es: 'Fuente: Autoritat del Transport Metropolità (ATM), datos abiertos T-mobilitat. Última actualización: hora de cada consulta.',
    },
    links: [{ href: 'https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes', label: 't-mobilitat.cat' }],
  },
  {
    id: 'icgc-geocoder',
    name: 'ICGC',
    text: {
      en: 'Search: Institut Cartogràfic i Geològic de Catalunya (ICGC) Geocoder, CC BY 4.0.',
      es: 'Búsqueda: Geocodificador del Institut Cartogràfic i Geològic de Catalunya (ICGC), CC BY 4.0.',
    },
    links: [{ href: 'https://www.icgc.cat/en/ICGC/Public-Information/Transparency/Re-use-information', label: 'icgc.cat' }],
  },
  {
    id: 'icgc-contextmaps',
    name: 'ICGC ContextMaps',
    text: {
      en: 'ContextMaps: Institut Cartogràfic i Geològic de Catalunya | © OpenMapTiles © OpenStreetMap contributors. CC BY 4.0 (Catalonia), ODbL (rest of the world).',
      es: 'ContextMaps: Institut Cartogràfic i Geològic de Catalunya | © OpenMapTiles © colaboradores de OpenStreetMap. CC BY 4.0 (Cataluña), ODbL (resto del mundo).',
    },
    links: [{ href: 'https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps', label: 'ContextMaps' }],
  },
  {
    // Map tile fallback (slice 9, map/tiles.ts): used when ICGC tiles fail.
    id: 'openfreemap',
    name: 'OpenFreeMap',
    text: {
      en: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap',
      es: 'OpenFreeMap © OpenMapTiles Datos de OpenStreetMap',
    },
    links: [{ href: 'https://openfreemap.org/', label: 'openfreemap.org' }],
  },
  {
    id: 'osm',
    name: 'OpenStreetMap',
    text: {
      en: '© OpenStreetMap contributors. Data available under the Open Database Licence (ODbL). FGC station exits: OpenStreetMap extract of {osmDate}, adapted. Fix the map: openstreetmap.org/fixthemap',
      es: '© colaboradores de OpenStreetMap. Datos bajo la Open Database Licence (ODbL). Salidas de estaciones FGC: extracto de OpenStreetMap del {osmDate}, adaptado. Corrige el mapa: openstreetmap.org/fixthemap',
    },
    links: [
      { href: 'https://www.openstreetmap.org/copyright', label: 'openstreetmap.org/copyright' },
      { href: 'https://www.openstreetmap.org/fixthemap', label: 'openstreetmap.org/fixthemap' },
    ],
  },
  {
    id: 'fossgis',
    name: 'Valhalla / OSRM (FOSSGIS)',
    text: {
      en: 'Walking directions: FOSSGIS e.V. routing servers (Valhalla, OSRM), data © OpenStreetMap contributors.',
      es: 'Indicaciones a pie: servidores de FOSSGIS e.V. (Valhalla, OSRM), datos © colaboradores de OpenStreetMap.',
    },
    links: [{ href: 'https://routing.openstreetmap.de/about.html', label: 'routing.openstreetmap.de' }],
  },
  {
    id: 'transitous',
    name: 'Transitous',
    text: {
      en: 'Fallback itineraries: Transitous. Data sources: transitous.org/sources',
      es: 'Itinerarios alternativos: Transitous. Fuentes: transitous.org/sources',
    },
    links: [{ href: 'https://transitous.org/sources/', label: 'transitous.org/sources' }],
  },
  {
    id: 'photon',
    name: 'Photon',
    text: {
      en: 'Place search: Photon by komoot, data © OpenStreetMap contributors.',
      es: 'Búsqueda de lugares: Photon de komoot, datos © colaboradores de OpenStreetMap.',
    },
    links: [{ href: 'https://photon.komoot.io/', label: 'photon.komoot.io' }],
  },
];

export function licenceText(entry: LicenceEntry, lang: Lang): string {
  return entry.text[lang]
    .replace('{tmbDate}', formatDataDate(DATA_DATES.tmb, lang))
    .replace('{fgcDate}', formatDataDate(DATA_DATES.fgc, lang))
    .replace('{osmDate}', formatDataDate(DATA_DATES.osm, lang));
}
