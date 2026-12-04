import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { fillLogin } from './fillLogin';

const login = { officeId: '12345', username: 'scheduler', password: 'pw' };
const page = `<form>
  <input id="practiceLocationId" type="text"><input id="loginName" type="text"><input id="password" type="password">
  <button id="btnLogin" type="submit">Login</button></form>`;

describe('fillLogin', () => {
  it('types the three boxes and presses Login once', () => {
    const dom = new JSDOM(page, { url: 'https://pm.eyefinity.com/Login' });
    const doc = dom.window.document;
    const clicked = vi.fn((e: Event) => e.preventDefault());
    doc.querySelector('#btnLogin')!.addEventListener('click', clicked);
    (globalThis as Record<string, unknown>).HTMLInputElement = dom.window.HTMLInputElement;
    (globalThis as Record<string, unknown>).Event = dom.window.Event;

    expect(fillLogin(doc, login)).toBe(true);
    expect((doc.querySelector('#practiceLocationId') as HTMLInputElement).value).toBe('12345');
    expect((doc.querySelector('#loginName') as HTMLInputElement).value).toBe('scheduler');
    expect((doc.querySelector('#password') as HTMLInputElement).value).toBe('pw');
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('touches nothing when the page is not the sign-in form', () => {
    const doc = new JSDOM('<input id="loginName"><p>Calendar</p>').window.document;
    expect(fillLogin(doc, login)).toBe(false);
    expect((doc.querySelector('#loginName') as HTMLInputElement).value).toBe('');
  });
});
