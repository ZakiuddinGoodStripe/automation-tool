import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'ChartFill',
    // storage: settings, booking progress and the sign-in token. sidePanel: the panel that stays open beside Eyefinity.
    // alarms: the background's 5-minute calendar sync.
    // scripting: after an update, puts the web-app bridge back into already-open web-app pages, so nobody has to refresh them.
    // browsingData: signs Eyefinity out when the linked staff user changes.
    permissions: ['storage', 'sidePanel', 'alarms', 'scripting', 'browsingData'],
    // The server's host is unknown until it is configured, so access is requested at runtime for
    // that one host when the operator saves it in Settings, never granted up front.
    // Fixed, never configurable: lets the background find the open Eyefinity tab to search through (web app patient lookup).
    // The web app's pages: the bridge is injected into them again after an update (background.ts).
    host_permissions: ['https://pm.eyefinity.com/*', 'https://scheduler.drpriya.com/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    action: { default_title: 'Open ChartFill' },
    // Runs the Eyefinity tasks tab's next step without reaching for the side panel. Chrome lets the operator change the keys
    // at chrome://extensions/shortcuts.
    commands: {
      'next-step': { suggested_key: { default: 'Alt+Shift+N' }, description: 'ChartFill: next step on the current visit' },
    },
  },
});
