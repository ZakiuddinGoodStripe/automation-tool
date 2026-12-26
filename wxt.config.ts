import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // localhost is trusted only by `npm run dev` and `npm run build:local`, never by the store build.
  manifest: ({ mode }) => {
    const local = mode === 'development' || process.env.WXT_LOCAL_WEBAPP === '1' ? ['http://localhost/*', 'http://127.0.0.1/*'] : [];
    return {
      name: 'ChartFill',
      // storage: settings, booking progress and the sign-in token. sidePanel: the panel that stays open beside Eyefinity.
      // alarms: the background's 5-minute calendar sync.
      // scripting: after an update, puts the web-app bridge back into already-open web-app pages, so nobody has to refresh them.
      // browsingData: signs Eyefinity out when the linked staff user changes.
      permissions: ['storage', 'sidePanel', 'alarms', 'scripting', 'browsingData'],
      // The server (SERVER_URL in src/settings/settings.ts) is fixed, so its host is granted up front.
      // Fixed, never configurable: lets the background find the open Eyefinity tab to search through (web app patient lookup).
      // The web app's pages: the bridge is injected into them again after an update (background.ts).
      host_permissions: ['https://pm.eyefinity.com/*', 'https://scheduler.drpriya.com/*', 'https://doctor-assistant-api.azurewebsites.net/*', ...local],
      optional_host_permissions: local,
      action: { default_title: 'Open ChartFill' },
      // Runs the Eyefinity tasks tab's next step without reaching for the side panel. Chrome lets the operator change the keys
      // at chrome://extensions/shortcuts.
      commands: {
        'next-step': { suggested_key: { default: 'Alt+Shift+N' }, description: 'ChartFill: next step on the current visit' },
      },
    };
  },
});
