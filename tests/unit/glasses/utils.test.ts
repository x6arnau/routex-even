import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  abbreviateStreet,
  alignRow,
  alignThree,
  centerLine,
  fitLine,
  truncateBytes,
  utf8Bytes,
  wrapText,
} from '../../../src/glasses/utils';
import { ARROW_GLYPH, ARROW_KINDS, arrowKindFor, arrowKindForBearing, arrowKindForStage } from '../../../src/map/arrows';
import { progressBar } from '../../../src/glasses/screens/on-board';

describe('byte helpers', () => {
  it('counts UTF-8 bytes', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('·')).toBe(2);
    expect(utf8Bytes('→')).toBe(3);
  });

  it('truncates on code point boundaries and appends ...', () => {
    const s = 'Bájate en la próxima → Passeig de Gràcia';
    const cut = truncateBytes(s, 20);
    expect(utf8Bytes(cut)).toBeLessThanOrEqual(20);
    expect(cut.endsWith('...')).toBe(true);
    expect(truncateBytes('short', 63)).toBe('short');
    expect(utf8Bytes(truncateBytes('→'.repeat(40), 63))).toBeLessThanOrEqual(63);
  });

  it('fitLine respects both the pixel width and the byte budget', () => {
    const line = fitLine('★ Molí Nou | Ciutat Cooperativa · Hospital de la Santa Creu i Sant Pau', 290, 63);
    expect(getTextWidth(line)).toBeLessThanOrEqual(290);
    expect(utf8Bytes(line)).toBeLessThanOrEqual(63);
  });
});

describe('alignment', () => {
  it('alignRow puts the right part at the right edge and never overflows', () => {
    const row = alignRow('21:43  a pie', '1,8km  23min', 544);
    expect(getTextWidth(row)).toBeLessThanOrEqual(544);
    expect(getTextWidth(row)).toBeGreaterThan(520);
    const tight = alignRow('Otra ruta a Basílica de la Sagrada Família del Eixample de Barcelona', '21:43', 544);
    expect(getTextWidth(tight)).toBeLessThanOrEqual(544);
    expect(tight.endsWith('21:43')).toBe(true);
    expect(alignRow('Routex', '', 544)).toBe('Routex');
  });

  it('alignThree and centerLine stay within the width', () => {
    expect(getTextWidth(alignThree('a', 'centre', 'b', 544))).toBeLessThanOrEqual(544);
    expect(getTextWidth(centerLine('Routex', 544))).toBeLessThanOrEqual(544);
  });

  it('wrapText wraps words and cuts the last line with ...', () => {
    const lines = wrapText('Abre Routex en el móvil para guardar Casa y tus lugares. Después elige destino aquí.', 300, 2);
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(getTextWidth(l)).toBeLessThanOrEqual(300);
    expect(lines[1].endsWith('...')).toBe(true);
  });
});

describe('street names and arrows', () => {
  it('abbreviates street types only', () => {
    expect(abbreviateStreet('Carrer de Mallorca')).toBe('C/ de Mallorca');
    expect(abbreviateStreet("Carrer d'Aragó")).toBe("C/ d'Aragó");
    expect(abbreviateStreet('Avinguda Diagonal')).toBe('Av. Diagonal');
    expect(abbreviateStreet('Passeig de Gràcia')).toBe('Pg. de Gràcia');
    expect(abbreviateStreet("Plaça d'Espanya")).toBe("Pl. d'Espanya");
    expect(abbreviateStreet('Gran Via de les Corts Catalanes')).toBe('Gran Via');
    expect(abbreviateStreet('Rambla de Catalunya')).toBe('Rambla de Catalunya');
  });

  it('has 13 sprites, each with a confirmed glyph', () => {
    expect(ARROW_KINDS).toHaveLength(13);
    expect(new Set(ARROW_KINDS.map((k) => ARROW_GLYPH[k]))).toEqual(new Set([...'↑↖↗←→↙↘↓↕▼▲◎']));
  });

  it('maps maneuvers and stages to sprites', () => {
    expect(arrowKindFor('turn', 'left')).toBe('left');
    expect(arrowKindFor('continue', 'straight')).toBe('straight');
    expect(arrowKindFor('depart')).toBe('straight');
    expect(arrowKindFor('enter_station')).toBe('enter_station');
    expect(arrowKindForStage('turn', 'right', 'far')).toBe('straight');
    expect(arrowKindForStage('turn', 'right', 'prepare')).toBe('right');
    expect(arrowKindForBearing(-45)).toBe('slight_left');
    expect(arrowKindForBearing(180)).toBe('uturn');
  });

  it('progress bar: ≤ 20 cells, ○ at the position', () => {
    expect(progressBar(8, 0)).toBe('○──────────────');
    expect(progressBar(8, 7)).toBe('━━━━━━━━━━━━━━○');
    expect([...progressBar(30, 10)]).toHaveLength(20);
    expect(progressBar(3, 1)).toBe('━━○──');
  });
});
