import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

// What can cover the page, top layer first. Back closes it like a tap outside
// it, so a dialog that only closes with its own buttons stays open.
const LAYERS = [
  '.modal-overlay, .prel-modal-overlay, .prel-cat-modal-overlay, .prel-add-backdrop, .session-expiry-overlay',
  '.notif-sheet-backdrop, .notif-backdrop',
  '.mobile-menu:not(.is-closing) .mobile-menu-backdrop',
  '.assistant-list-backdrop',
];

function findTopLayer() {
  for (const selector of LAYERS) {
    // Not offsetParent: it is null for position: fixed, even on screen
    const shown = [...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length > 0);
    if (shown.length) return shown[shown.length - 1];
  }
  return null;
}

function handleBack({ canGoBack }) {
  const layer = findTopLayer();
  if (layer) layer.click();
  else if (canGoBack) window.history.back();
  else App.minimizeApp(); // not exitApp: it would stop the GPS tracking
}

/**
 * Android Back button. Once the App plugin is in the APK, Back does nothing by
 * itself on the first page, so this must also run on the login page. Call once:
 * Capacitor removes the listener when the page reloads.
 */
export function initBackButton() {
  if (!Capacitor.isNativePlatform()) return;
  // Older APKs load this same site without the plugin: Back leaves the app there
  if (!Capacitor.isPluginAvailable('App')) return;
  App.addListener('backButton', handleBack);
}
