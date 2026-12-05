// Example data for the screen VARIANTS (gallery, page-budget tests) and the slice-1 demo home.
// The trip is the product-spec §7 walkthrough: hotel near Plaça d'Espanya → Sagrada Família,
// weekday 18:05, walk → L3 → change at Diagonal → L5 → exit → walk. Names are real; times,
// entrances and exits are illustrative.

/** Madrid wall-clock time on 2026-12-04 (CET, UTC+1) as epoch ms. */
/*@__NO_SIDE_EFFECTS__*/
export function madrid(h: number, m: number, s = 0): number {
  return Date.UTC(2026, 11, 4, h - 1, m, s);
}

export const T0 = madrid(18, 5);

export const DEMO = {
  place: 'Sagrada Família',
  placeLong: 'Basílica de la Sagrada Família',
  origin: "Hotel Plaça d'Espanya",
  departAt: madrid(18, 5),
  arriveAt: madrid(18, 36),
  l3: { line: 'L3', headsign: 'Trinitat Nova', from: 'Espanya', to: 'Diagonal' },
  l5: { line: 'L5', headsign: "Vall d'Hebron", from: 'Diagonal', to: 'Sagrada Família' },
  l3Stops: ['Espanya', 'Poble Sec', 'Paral·lel', 'Drassanes', 'Liceu', 'Catalunya', 'Passeig de Gràcia', 'Diagonal'],
  l5Stops: ['Diagonal', 'Verdaguer', 'Sagrada Família'],
  tmbDate: '01/12/2026',
} as const;

/**
 * Example service-alert texts, in the HUD language: the Worker answers alerts in the requested
 * language first (api-contract §2.9) and the ATM feed carries es / en / ca translations, so an
 * English HUD shows English alert text. Wording follows the `alerts=demo` fixture.
 */
export const DEMO_ALERTS = {
  l5NoService: { es: 'sin servicio en Sagrada Família', en: 'no service at Sagrada Família' },
  l5Interrupted: { es: 'Servicio interrumpido entre Sagrada Família y Diagonal', en: 'Service interrupted between Sagrada Família and Diagonal' },
  l3NoService: { es: 'sin servicio', en: 'no service' },
  reducedFrequency: { es: 'frecuencia reducida', en: 'reduced frequency' },
  l4Works: {
    es: 'Obras entre Verdaguer y Urquinaona. Trenes cada 8 min hasta el 14/12. Usa la L5 o la L2 como alternativa entre Verdaguer y Passeig de Gràcia.',
    en: 'Works between Verdaguer and Urquinaona. Trains every 8 min until 14/12. Use L5 or L2 instead between Verdaguer and Passeig de Gràcia.',
  },
  liftVerdaguer: { es: 'ascensor fuera de servicio en Verdaguer', en: 'lift out of service at Verdaguer' },
} as const satisfies Record<string, { es: string; en: string }>;
