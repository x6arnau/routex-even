// S2 destinations: "Select destination:" list of saved places or recents (hud-design §9 S2).
import { getTextWidth, pxTruncate } from '@evenrealities/pretext';
import { t, type Lang } from '../../i18n';
import { formatDistance } from '../../i18n/format';
import { LAYOUT_DESTINATIONS, listItemPx } from '../layouts';
import type { DestinationItem, DestinationsView, HudRenderState } from '../types';
import { LIST_ITEM_BYTES, truncateBytes, utf8Bytes } from '../utils';
import { build, header, type ScreenModule, type ScreenVariant } from './common';
import { T0 } from './demo';

const MAX_ITEMS = 10;

function prefix(item: DestinationItem): string {
  if (item.kind === 'favourite') return '★ ';
  if (item.kind === 'recent') return '○ ';
  return '';
}

function itemName(lang: Lang, item: DestinationItem): string {
  if (item.kind === 'home') return item.name ?? t(lang, 'dest.home');
  if (item.kind === 'work') return item.name ?? t(lang, 'dest.work');
  return item.name ?? '';
}

/** `{prefix}{name} · {dist}`: the name is cut first so the distance always shows. */
export function destinationItemText(lang: Lang, item: DestinationItem, maxPx: number): string {
  const head = prefix(item);
  const tail = item.distanceM === undefined ? '' : ` · ${formatDistance(item.distanceM, lang)}`;
  let name = itemName(lang, item);
  const budgetPx = maxPx - getTextWidth(head) - getTextWidth(tail);
  if (getTextWidth(name) > budgetPx) name = pxTruncate(name, budgetPx);
  const budgetBytes = LIST_ITEM_BYTES - utf8Bytes(head) - utf8Bytes(tail);
  name = truncateBytes(name, budgetBytes);
  return `${head}${name}${tail}`;
}

export function renderDestinations(view: DestinationsView, lang: Lang): HudRenderState {
  const layout = LAYOUT_DESTINATIONS;
  const px = listItemPx(layout);
  const items = view.items.length
    ? view.items.slice(0, MAX_ITEMS).map((item) => destinationItemText(lang, item, px))
    : [t(lang, 'dest.empty')];
  return build({
    screen: 'destinations',
    variant: view.mode,
    layout,
    texts: { hdr: header(layout, t(lang, 'dest.title'), t(lang, view.mode === 'saved' ? 'dest.mode.saved' : 'dest.mode.recent')) },
    lists: { list: items },
  });
}

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<DestinationsView>[] {
  return [
    {
      name: 'saved',
      title: 'S2 Destinations: saved places',
      view: {
        screen: 'destinations',
        now: T0,
        mode: 'saved',
        items: [
          { kind: 'home', distanceM: 2100 },
          { kind: 'work', distanceM: 4800 },
          { kind: 'favourite', name: 'Basílica de la Sagrada Família', distanceM: 3400 },
          { kind: 'favourite', name: 'Mercat de Sant Antoni', distanceM: 1250 },
          { kind: 'favourite', name: 'Ciutat Universitària', distanceM: 6300 },
          { kind: 'favourite', name: 'Platja de la Barceloneta', distanceM: 3100 },
        ],
      },
    },
    {
      name: 'recent',
      title: 'S2 Destinations: recent',
      view: {
        screen: 'destinations',
        now: T0,
        mode: 'recent',
        items: [
          { kind: 'recent', name: 'Sagrada Família', distanceM: 3400 },
          { kind: 'recent', name: 'Molí Nou | Ciutat Cooperativa', distanceM: 9800 },
          { kind: 'recent', name: 'Hospital de la Santa Creu i Sant Pau', distanceM: 4400 },
          { kind: 'recent', name: 'Parc Güell', distanceM: 5200 },
        ],
      },
    },
    {
      name: 'noGps',
      title: 'S2 Destinations: no GPS fix',
      view: {
        screen: 'destinations',
        now: T0,
        mode: 'saved',
        items: [{ kind: 'home' }, { kind: 'work' }, { kind: 'favourite', name: 'Camp Nou' }],
      },
    },
    {
      name: 'empty',
      title: 'S2 Destinations: nothing saved',
      view: { screen: 'destinations', now: T0, mode: 'recent', items: [] },
    },
  ];
}

export const destinationsScreen: ScreenModule<DestinationsView> = { id: 'destinations', code: 'S2', render: renderDestinations };
