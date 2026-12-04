// Minimal HUD shell for slice 1: maps the app's UI state (no engine yet) to a screen view model,
// and renders it. Slice 2 replaces the hard-wired UI states with the journey engine's view.
import type { Lang } from '../i18n';
import { renderScreen } from './screens';
import type { DestinationItem, HomeItem, HudRenderState, HudScreenView, RenderFlags, TextColor } from './types';

export type HudUiState =
  | { kind: 'boot' }
  | { kind: 'firstRun' }
  | { kind: 'home'; refreshing?: boolean }
  | { kind: 'destinations'; mode: 'saved' | 'recent' }
  | { kind: 'searchHint' };

export interface HudAppData {
  saved: DestinationItem[];
  recents: DestinationItem[];
  /** GPS accuracy of the last fix; `null` = no fix yet. */
  gpsAccuracyM: number | null;
  metroAlerts: number;
  tmbDate: string;
}

/** Slice-1 demo data: Home and Work saved, no recents, no GPS (the simulator has none). */
export const DEMO_APP_DATA: HudAppData = {
  saved: [{ kind: 'home' }, { kind: 'work' }],
  recents: [],
  gpsAccuracyM: null,
  metroAlerts: 0,
  tmbDate: '01/12/2026',
};

/** S1, the boot card and the first-run card are root pages: double-tap → exit dialog. */
export function isRootPage(ui: HudUiState): boolean {
  return ui.kind === 'boot' || ui.kind === 'firstRun' || ui.kind === 'home';
}

export function homeItems(): HomeItem[] {
  return [{ kind: 'saved' }, { kind: 'recent' }, { kind: 'search' }];
}

export function toScreenView(ui: HudUiState, data: HudAppData, now: number): HudScreenView {
  switch (ui.kind) {
    case 'boot':
      return { screen: 'system', now, variant: 'boot', tmbDate: data.tmbDate };
    case 'firstRun':
      return { screen: 'system', now, variant: 'firstRun' };
    case 'searchHint':
      return { screen: 'system', now, variant: 'searchHint' };
    case 'home':
      return {
        screen: 'home',
        now,
        items: homeItems(),
        info: { metroAlerts: data.metroAlerts, gpsAccuracyM: data.gpsAccuracyM, refreshing: ui.refreshing },
      };
    case 'destinations':
      return { screen: 'destinations', now, mode: ui.mode, items: ui.mode === 'saved' ? data.saved : data.recents };
  }
}

/**
 * Visible feedback for a gesture without an action (hud-design §7): raise `foot` (or `hdr` on
 * pages without one) by one brightness level.
 */
export function withFeedback(state: HudRenderState): HudRenderState {
  const target = state.layout.text.find((d) => d.containerName === 'foot') ?? state.layout.text.find((d) => d.containerName === 'hdr');
  if (!target) return state;
  const current = state.textColors?.[target.containerName] ?? target.textColor ?? 4;
  const raised = Math.min(4, current + 1) as TextColor;
  return { ...state, textColors: { ...state.textColors, [target.containerName]: raised } };
}

export function renderHud(ui: HudUiState, data: HudAppData, now: number, lang: Lang, flags?: RenderFlags): HudRenderState {
  return renderScreen(toScreenView(ui, data, now), lang, flags);
}
