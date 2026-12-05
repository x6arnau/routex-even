// The README screenshot set (slice 11): which gallery items `npm run screens -- --out …` captures,
// in README order, with the EN / ES titles and one-line descriptions the README table uses.
// `item` is a gallery id (`<screen>:<variant>`, src/glasses/screens/catalog.ts) or `menu`: the
// contextual menu opened over the previous item. `slug` names the file: `NN-<slug>.png`.
// Phone shots come from the phone scenarios' `webShot` captures (tests/hud/scenarios/phone.ts).

export interface Bilingual {
  en: string;
  es: string;
}

export interface ReadmeScreen {
  slug: string;
  item: string;
  title: Bilingual;
  desc: Bilingual;
}

export interface PhoneShot {
  slug: string;
  /** Scenario that captures it, and the `webShot` name (`NN-web-<shot>.png`). */
  scenario: string;
  shot: string;
  title: Bilingual;
  desc: Bilingual;
}

export const README_SCREENS: ReadmeScreen[] = [
  {
    slug: 'boot',
    item: 'system:boot',
    title: { en: 'S12 Start-up', es: 'S12 Arranque' },
    desc: { en: 'Splash with the data sources while GPS and the network start.', es: 'Presentación con las fuentes de datos mientras arrancan el GPS y la red.' },
  },
  {
    slug: 'first-run',
    item: 'system:firstRun',
    title: { en: 'S12 First run', es: 'S12 Primer uso' },
    desc: { en: 'Nothing saved yet: open Routex on the phone to save Home.', es: 'Aún no hay nada guardado: abre Routex en el móvil para guardar Casa.' },
  },
  {
    slug: 'resuming',
    item: 'system:resuming',
    title: { en: 'S12 Resuming a route', es: 'S12 Reanudando la ruta' },
    desc: { en: 'After a restart, the saved journey picks up where it should be now.', es: 'Tras un reinicio, el viaje guardado sigue donde debería estar ahora.' },
  },
  {
    slug: 'home',
    item: 'home:default',
    title: { en: 'S1 Home', es: 'S1 Inicio' },
    desc: { en: 'Root page: saved places, recents, search on the phone; metro and GPS status.', es: 'Página raíz: sitios guardados, recientes, buscar en el móvil; estado del metro y del GPS.' },
  },
  {
    slug: 'home-active',
    item: 'home:active',
    title: { en: 'S1 Home: journey running', es: 'S1 Inicio: viaje en curso' },
    desc: { en: 'Double-tap during a trip comes here; the journey keeps running.', es: 'Un doble toque durante el viaje vuelve aquí; el viaje sigue en marcha.' },
  },
  {
    slug: 'home-ended',
    item: 'home:ended',
    title: { en: 'S1 Home: route ended', es: 'S1 Inicio: ruta terminada' },
    desc: { en: 'A saved journey too old to resume is dropped.', es: 'Un viaje guardado demasiado antiguo para reanudarlo se descarta.' },
  },
  {
    slug: 'destinations',
    item: 'destinations:saved',
    title: { en: 'S2 Destinations', es: 'S2 Destinos' },
    desc: { en: 'Home, Work and favourites with their distance.', es: 'Casa, Trabajo y favoritos con su distancia.' },
  },
  {
    slug: 'routes-loading',
    item: 'routeOptions:loading',
    title: { en: 'S3 Route options: loading', es: 'S3 Opciones de ruta: cargando' },
    desc: { en: 'Planning the trip.', es: 'Planificando el viaje.' },
  },
  {
    slug: 'routes',
    item: 'routeOptions:options',
    title: { en: 'S3 Route options', es: 'S3 Opciones de ruta' },
    desc: { en: 'Up to 3 walk + metro itineraries; `[!]` flags a line with a service alert.', es: 'Hasta 3 itinerarios a pie + metro; `[!]` marca una línea con aviso de servicio.' },
  },
  {
    slug: 'replan',
    item: 'routeOptions:replanAlert',
    title: { en: 'S3 Re-plan', es: 'S3 Recalcular' },
    desc: { en: 'Other routes from where you are when a line ahead is suspended.', es: 'Otras rutas desde donde estás cuando una línea por delante está suspendida.' },
  },
  {
    slug: 'walk',
    item: 'walk:far',
    title: { en: 'S4 Walk', es: 'S4 A pie' },
    desc: { en: 'Turn arrow, distance and street, with the heading-up minimap.', es: 'Flecha de giro, distancia y calle, con el minimapa orientado a la marcha.' },
  },
  {
    slug: 'walk-near',
    item: 'walk:near',
    title: { en: 'S4 Walk: near the turn', es: 'S4 A pie: cerca del giro' },
    desc: { en: 'The full instruction replaces the next-turn card at 50 m.', es: 'La instrucción completa sustituye a la tarjeta del siguiente giro a 50 m.' },
  },
  {
    slug: 'walk-rerouting',
    item: 'walk:rerouting',
    title: { en: 'S4 Walk: rerouting', es: 'S4 A pie: recalculando' },
    desc: { en: 'Off the route: the arrow points straight at the target while a new path loads.', es: 'Fuera de la ruta: la flecha apunta al destino mientras llega el nuevo camino.' },
  },
  {
    slug: 'walk-turn-around',
    item: 'walk:turnAround',
    title: { en: 'S4 Walk: turn around', es: 'S4 A pie: da la vuelta' },
    desc: { en: 'Walking the wrong way along the route.', es: 'Caminando en sentido contrario por la ruta.' },
  },
  {
    slug: 'walk-text',
    item: 'walk:text',
    title: { en: 'S4t Walk: text only', es: 'S4t A pie: solo texto' },
    desc: { en: 'The layout used when image sends fail (no arrow or minimap images).', es: 'El diseño que se usa cuando fallan los envíos de imágenes (sin flecha ni minimapa).' },
  },
  {
    slug: 'overview',
    item: 'overview:map',
    title: { en: 'S5 Overview', es: 'S5 Vista general' },
    desc: { en: 'Click on S4: north-up map of the whole trip with the ETA.', es: 'Clic en S4: mapa con el norte arriba de todo el viaje, con la llegada.' },
  },
  {
    slug: 'overview-zoom1',
    item: 'overview:zoom1',
    title: { en: 'S5 Overview: zoomed in', es: 'S5 Vista general: ampliada' },
    desc: { en: 'Swipe to zoom (three levels).', es: 'Desliza para ampliar (tres niveles).' },
  },
  {
    slug: 'overview-text',
    item: 'overview:text',
    title: { en: 'S5t Overview: text only', es: 'S5t Vista general: solo texto' },
    desc: { en: 'The trip as a list of legs when images are off.', es: 'El viaje como lista de tramos cuando no hay imágenes.' },
  },
  {
    slug: 'approach',
    item: 'approach:ok',
    title: { en: 'S6 Approach', es: 'S6 Llegando a la estación' },
    desc: { en: 'The entrance to use and the next trains, about 300 m before the station.', es: 'El acceso que debes usar y los próximos trenes, unos 300 m antes de la estación.' },
  },
  {
    slug: 'approach-only-just',
    item: 'approach:onlyJust',
    title: { en: 'S6 Approach: only just', es: 'S6 Llegando: muy justo' },
    desc: { en: 'You will barely make the train.', es: 'Llegarás al tren por muy poco.' },
  },
  {
    slug: 'platform',
    item: 'platform:realtime',
    title: { en: 'S7 Platform', es: 'S7 Andén' },
    desc: { en: 'Line and direction, live countdown, stops to ride.', es: 'Línea y dirección, cuenta atrás en tiempo real, paradas del trayecto.' },
  },
  {
    slug: 'on-board',
    item: 'onBoard:normal',
    title: { en: 'S8 On board', es: 'S8 En el tren' },
    desc: { en: 'Next stop, stops remaining and a progress bar.', es: 'Próxima parada, paradas restantes y barra de progreso.' },
  },
  {
    slug: 'get-off',
    item: 'onBoard:getOff',
    title: { en: 'S8 Get off at the next stop', es: 'S8 Bájate en la próxima' },
    desc: { en: 'The P1 alert at the stop before yours.', es: 'El aviso P1 en la parada anterior a la tuya.' },
  },
  {
    slug: 'on-board-assumed',
    item: 'onBoard:assumed',
    title: { en: 'S8 On board: boarding assumed', es: 'S8 En el tren: subida supuesta' },
    desc: { en: 'Underground, boarding is inferred from the timetable; the menu undoes it.', es: 'Bajo tierra, la subida se deduce del horario; el menú la deshace.' },
  },
  {
    slug: 'transfer',
    item: 'transfer:default',
    title: { en: 'S9 Transfer', es: 'S9 Transbordo' },
    desc: { en: 'Which line and direction to change to, with the next trains.', es: 'A qué línea y dirección cambiar, con los próximos trenes.' },
  },
  {
    slug: 'exit',
    item: 'exit:default',
    title: { en: 'S10 Exit', es: 'S10 Salida' },
    desc: { en: 'The exit to leave by and the first turn outside.', es: 'La salida que debes tomar y el primer giro fuera.' },
  },
  {
    slug: 'exit-lift',
    item: 'exit:lift',
    title: { en: 'S10 Exit: lift alternative', es: 'S10 Salida: alternativa con ascensor' },
    desc: { en: 'A lift exit nearby, and how much longer it is.', es: 'Una salida con ascensor cerca, y cuánto más larga es.' },
  },
  {
    slug: 'arrived',
    item: 'arrived:default',
    title: { en: 'S11 Arrived', es: 'S11 Has llegado' },
    desc: { en: 'Trip summary.', es: 'Resumen del viaje.' },
  },
  {
    slug: 'alert-banner',
    item: 'walk:alertBanner',
    title: { en: 'P2 Service alert banner', es: 'P2 Aviso de servicio' },
    desc: { en: 'A disruption on a line ahead, shown once during the trip; the alert text comes in your language when the operator publishes it.', es: 'Una incidencia en una línea por delante, mostrada una vez durante el viaje; el texto del aviso llega en tu idioma cuando el operador lo publica.' },
  },
  {
    slug: 'menu',
    item: 'menu',
    title: { en: 'Navigation menu', es: 'Menú de navegación' },
    desc: { en: 'The system contextual menu: Overview, Reroute, Next train, Alerts, End route.', es: 'El menú contextual del sistema: Vista general, Recalcular, Siguiente tren, Avisos, Terminar ruta.' },
  },
  {
    slug: 'alert-detail',
    item: 'system:alertDetail',
    title: { en: 'S12 Alert detail', es: 'S12 Detalle del aviso' },
    desc: { en: 'Menu → Alerts: the full text of each alert on your lines.', es: 'Menú → Avisos: el texto completo de cada aviso de tus líneas.' },
  },
  {
    slug: 'gps-wait',
    item: 'system:gpsWait',
    title: { en: 'S12 Waiting for GPS', es: 'S12 Esperando al GPS' },
    desc: { en: 'No position fix yet.', es: 'Aún no hay posición.' },
  },
  {
    slug: 'offline',
    item: 'system:offline',
    title: { en: 'S12 Offline', es: 'S12 Sin conexión' },
    desc: { en: 'No network: planning needs internet; click to retry.', es: 'Sin red: planificar necesita internet; clic para reintentar.' },
  },
  {
    slug: 'error',
    item: 'system:error',
    title: { en: 'S12 Error', es: 'S12 Error' },
    desc: { en: 'A data source failed; click to retry.', es: 'Ha fallado una fuente de datos; haz clic para reintentar.' },
  },
];

export const PHONE_SHOTS: PhoneShot[] = [
  {
    slug: 'phone-search',
    scenario: 'phone-search',
    shot: 'search',
    title: { en: 'Search', es: 'Buscar' },
    desc: { en: 'ICGC addresses and stations plus OpenStreetMap places, nearest first.', es: 'Direcciones y estaciones del ICGC más lugares de OpenStreetMap, los más cercanos primero.' },
  },
  {
    slug: 'phone-route',
    scenario: 'phone-search',
    shot: 'route-preview',
    title: { en: 'Route preview', es: 'Vista previa de la ruta' },
    desc: { en: 'The options the glasses found; Start on glasses.', es: 'Las opciones que han encontrado las gafas; Empezar en las gafas.' },
  },
  {
    slug: 'phone-places',
    scenario: 'phone-places',
    shot: 'places',
    title: { en: 'Places', es: 'Lugares' },
    desc: { en: 'Home, Work, favourites and recents, the same lists the glasses show.', es: 'Casa, Trabajo, favoritos y recientes, las mismas listas que muestran las gafas.' },
  },
  {
    slug: 'phone-settings',
    scenario: 'phone-settings',
    shot: 'settings-before',
    title: { en: 'Settings', es: 'Ajustes' },
    desc: { en: 'Language, prefer lifts, phone compass, licences.', es: 'Idioma, preferir ascensores, brújula del móvil, licencias.' },
  },
];

export type ScreensLang = 'es' | 'en';

/** docs/screenshots/manifest.json: what `npm run readme:screens` renders the README table from. */
export interface ScreensManifest {
  /** Version of the installed simulator package that took the screenshots. */
  simulator: string;
  note: string;
  langs: ScreensLang[];
  screens: Array<{ n: number; id: string; screen: string; variant: string; title: Bilingual; description: Bilingual; file: string }>;
  phone: Array<{ id: string; title: Bilingual; description: Bilingual; file: string }>;
}

/** HUD screenshot file name of README row `index` (0-based): `NN-<slug>.png`, NN from 01. */
export function screenFile(index: number, slug: string): string {
  return `${String(index + 1).padStart(2, '0')}-${slug}.png`;
}

/** The single source of the exported file names: screens.ts writes these, the README links them. */
export function buildManifest(langs: ScreensLang[], simulator: string): ScreensManifest {
  return {
    simulator,
    note: 'Even Hub simulator, mocked data and GPS',
    langs,
    screens: README_SCREENS.map((r, i) => {
      const [screen, variant] = r.item === 'menu' ? ['menu', 'overlay'] : r.item.split(':');
      return { n: i + 1, id: r.slug, screen, variant, title: r.title, description: r.desc, file: screenFile(i, r.slug) };
    }),
    phone: PHONE_SHOTS.map((p) => ({ id: p.slug, title: p.title, description: p.desc, file: `${p.slug}.png` })),
  };
}
