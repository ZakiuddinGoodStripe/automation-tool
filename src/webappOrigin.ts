/**
 * Which web page origins may ask the extension for patient data (webapp-bridge.content.ts). Chrome match patterns ignore
 * the port, so the exact origins are checked here. Every build answers the live web app and its usual dev server
 * (port 5173, which the front desk machine runs with the production build loaded); development builds (`npm run dev`)
 * also answer a dev server on any other localhost / 127.0.0.1 port.
 */
const ALLOWED_ORIGINS = ['https://scheduler.drpriya.com', 'http://localhost:5173', 'http://127.0.0.1:5173'];

export function isAllowedWebappOrigin(origin: string, dev: boolean): boolean {
  return ALLOWED_ORIGINS.includes(origin) || (dev && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
}
