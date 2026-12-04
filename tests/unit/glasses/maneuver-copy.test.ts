import { describe, expect, it } from 'vitest';
import { instructionText } from '../../../src/glasses/screens/walk-family';

describe('maneuver copy for unnamed streets (OTP bogusName)', () => {
  it('uses a generic street word, never an invented name or a dangling preposition', () => {
    expect(instructionText('es', { type: 'turn', direction: 'left' })).toBe('Gira a la izquierda en la calle');
    expect(instructionText('en', { type: 'turn', direction: 'left' })).toBe('Turn left onto the street');
    expect(instructionText('es', { type: 'depart' })).toBe('Camina por la calle');
    expect(instructionText('en', { type: 'continue', direction: 'straight' })).toBe('Continue on the street');
  });

  it('keeps real street names', () => {
    expect(instructionText('es', { type: 'turn', direction: 'right', street: 'Carrer de la Marina' })).toMatch(/^Gira a la derecha en .*Marina$/);
  });
});
