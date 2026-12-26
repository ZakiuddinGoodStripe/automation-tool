import { describe, expect, it } from 'vitest';
import { isAllowedWebappOrigin } from './webappOrigin';

describe('isAllowedWebappOrigin', () => {
  it('the store build answers the live web app only', () => {
    expect(isAllowedWebappOrigin('https://scheduler.drpriya.com', false, false)).toBe(true);
    for (const o of ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost', 'http://scheduler.drpriya.com'])
      expect(isAllowedWebappOrigin(o, false, false)).toBe(false);
  });

  it('a local build (npm run build:local) also answers the dev server on port 5173 only', () => {
    for (const o of ['https://scheduler.drpriya.com', 'http://localhost:5173', 'http://127.0.0.1:5173'])
      expect(isAllowedWebappOrigin(o, false, true)).toBe(true);
    for (const o of ['http://127.0.0.1:5190', 'http://localhost:5180', 'http://localhost', 'http://scheduler.drpriya.com'])
      expect(isAllowedWebappOrigin(o, false, true)).toBe(false);
  });

  it('development also answers localhost and 127.0.0.1 on any port', () => {
    for (const o of ['https://scheduler.drpriya.com', 'http://localhost:5173', 'http://localhost:5180', 'http://127.0.0.1:5181', 'http://localhost'])
      expect(isAllowedWebappOrigin(o, true)).toBe(true);
  });

  it('development still refuses look-alike and other hosts', () => {
    for (const o of ['http://localhost.evil.com:5173', 'http://evil.com', 'https://localhost:5173', 'http://127.0.0.2:5173', 'http://localhost:5173/x', 'null'])
      expect(isAllowedWebappOrigin(o, true)).toBe(false);
  });
});
