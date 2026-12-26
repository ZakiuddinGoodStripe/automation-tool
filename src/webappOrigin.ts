/** Also trust a web app on this computer: `npm run dev`, or `npm run build:local` (the desk PC that runs its own web app). */
export const LOCAL_WEBAPP = import.meta.env.DEV || import.meta.env.WXT_LOCAL_WEBAPP === '1';

/**
 * Which web page origins may ask the extension for patient data (webapp-bridge.content.ts). Chrome match patterns ignore
 * the port, so the exact origins are checked here. The store build answers the live web app only; a local build also
 * answers its usual dev server (port 5173, which the front desk machine runs); development builds (`npm run dev`)
 * also answer a dev server on any other localhost / 127.0.0.1 port.
 */
const LIVE_ORIGIN = 'https://scheduler.drpriya.com';
const LOCAL_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function isAllowedWebappOrigin(origin: string, dev: boolean, local = LOCAL_WEBAPP): boolean {
  return origin === LIVE_ORIGIN || (local && LOCAL_ORIGINS.includes(origin)) || (dev && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
}
