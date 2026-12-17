import { describe, expect, it } from 'vitest';
import { isSaveDone, isUnsavedExamPage } from './examSaveDetect';

const NEW = 'https://pm.eyefinity.com/Patient/NewExam?id=37&oid=0&examId=0&return=exam';

describe('isUnsavedExamPage', () => {
  it('is the new-exam page with examId 0 or none, in any case', () => {
    expect(isUnsavedExamPage(NEW)).toBe(true);
    expect(isUnsavedExamPage('https://pm.eyefinity.com/patient/newexam?id=37')).toBe(true);
  });
  it('is not a saved exam, another page, or junk', () => {
    expect(isUnsavedExamPage('https://pm.eyefinity.com/Patient/NewExam?id=37&examId=991')).toBe(false);
    expect(isUnsavedExamPage('https://pm.eyefinity.com/Patient/Exams?id=37')).toBe(false);
    expect(isUnsavedExamPage(undefined)).toBe(false);
    expect(isUnsavedExamPage('not a url')).toBe(false);
  });
});

describe('isSaveDone', () => {
  const left = 'https://pm.eyefinity.com/Patient/Exams?id=37';
  it('needs a recent click and a page that left the unsaved exam', () => {
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: left })).toBe(true);
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: 'https://pm.eyefinity.com/Patient/NewExam?id=37&examId=991' })).toBe(true);
  });
  it('is not done while still on the unsaved page (a validation error reloads it)', () => {
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: NEW })).toBe(false);
  });
  it('is not done when the page left for the sign-in page or another site (a timed-out session is not a save)', () => {
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: 'https://pm.eyefinity.com/Login?ReturnUrl=%2FPatient%2FNewExam' })).toBe(false);
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: 'https://example.com/' })).toBe(false);
    expect(isSaveDone({ clickedAt: 1000, now: 5000, url: undefined })).toBe(false);
  });
  it('is not done without a click or with an old one', () => {
    expect(isSaveDone({ clickedAt: undefined, now: 5000, url: left })).toBe(false);
    expect(isSaveDone({ clickedAt: 1000, now: 1000 + 120_001, url: left })).toBe(false);
    expect(isSaveDone({ clickedAt: 1000, now: 1000 + 120_000, url: left })).toBe(true);
  });
});
