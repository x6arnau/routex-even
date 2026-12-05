// Phone Licences (F09): MIT, every NOTICE provider with its credit (data-sources "Phone: Licences
// screen" wording), update dates, links, the coverage limits and the not-for-emergencies note.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LicencesScreen } from '../../src/phone/licences';
import { DATA_DATES, formatDataDate, LICENCE_ENTRIES } from '../../src/phone/licences-data';
import { renderScreen } from './helpers';

const NOTICE = readFileSync(path.resolve('NOTICE'), 'utf8');
const DATA_SOURCES = readFileSync(path.resolve('docs/data-sources.md'), 'utf8').replaceAll('\\|', '|');

describe('phone Licences', () => {
  it('states the MIT licence and the emergency disclaimer', () => {
    renderScreen(<LicencesScreen />, '/licences');
    expect(screen.getByRole('heading', { level: 1, name: 'Licences' })).toBeTruthy();
    expect(screen.getByText(/open-source software under the MIT License/)).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/not an emergency service/);
    expect(screen.getByText(/scheduled-only on some lines/)).toBeTruthy();
  });

  it('has an entry for every NOTICE provider (TMB, FGC, ATM, ICGC, OpenFreeMap, OSM/ODbL, Transitous, FOSSGIS, Photon)', () => {
    renderScreen(<LicencesScreen />, '/licences');
    const list = screen.getByTestId('licence-list');
    for (const [provider, re] of [
      ['TMB', /Transports Metropolitans de Barcelona \(TMB\)/],
      ['FGC', /Ferrocarrils de la Generalitat de Catalunya \(FGC\), CC BY 4\.0/],
      ['ATM', /Autoritat del Transport Metropolità \(ATM\)/],
      ['ICGC', /Institut Cartogràfic i Geològic de Catalunya \(ICGC\) Geocoder, CC BY 4\.0/],
      ['ContextMaps', /ContextMaps: Institut Cartogràfic i Geològic de Catalunya \| © OpenMapTiles/],
      ['OpenFreeMap', /OpenFreeMap © OpenMapTiles Data from OpenStreetMap/],
      ['OpenStreetMap', /© OpenStreetMap contributors\. Data available under the Open Database Licence \(ODbL\)/],
      ['Transitous', /Fallback itineraries: Transitous/],
      ['FOSSGIS', /FOSSGIS e\.V\. routing servers \(Valhalla, OSRM\)/],
      ['Photon', /Photon by komoot/],
    ] as const) {
      expect(NOTICE, `NOTICE mentions ${provider}`).toContain(provider === 'FOSSGIS' ? 'FOSSGIS' : provider);
      expect(within(list).getByText(re), provider).toBeTruthy();
    }
  });

  it('uses the data-sources wording for every entry (placeholders filled)', () => {
    for (const entry of LICENCE_ENTRIES) {
      for (const lang of ['en', 'es'] as const) {
        // The table's text up to the first placeholder (the OSM and ATM entries add Routex details after it).
        const head = entry.text[lang].split(/\{|Last updated: time|Última actualización: hora|FGC station exits|Salidas de estaciones/)[0].trim();
        expect(DATA_SOURCES.includes(head), `${entry.id} ${lang}: "${head}"`).toBe(true);
      }
    }
  });

  it('shows the update dates (TMB, FGC, OSM) and the links', () => {
    renderScreen(<LicencesScreen />, '/licences');
    expect(screen.getByText(new RegExp(`Last updated: ${DATA_DATES.tmb}`))).toBeTruthy();
    expect(screen.getByText(new RegExp(`Last updated: ${DATA_DATES.fgc}`))).toBeTruthy();
    const tmb = screen.getByRole('link', { name: 'Open TMB: developer.tmb.cat' });
    expect(tmb.getAttribute('href')).toBe('https://developer.tmb.cat');
    expect(tmb.getAttribute('rel')).toContain('noopener');
    expect(screen.getAllByRole('link').length).toBeGreaterThanOrEqual(LICENCE_ENTRIES.length);
  });

  it('Spanish: Spanish credits and dd/mm/yyyy dates', () => {
    renderScreen(<LicencesScreen />, '/licences', { lang: 'es' });
    expect(screen.getByRole('heading', { level: 1, name: 'Licencias' })).toBeTruthy();
    expect(screen.getByText(new RegExp(`Última actualización: ${formatDataDate(DATA_DATES.tmb, 'es')}`))).toBeTruthy();
    expect(formatDataDate('2026-12-03', 'es')).toBe('03/12/2026');
    expect(screen.getByText(/© colaboradores de OpenStreetMap\. Datos bajo la Open Database Licence/)).toBeTruthy();
  });
});
