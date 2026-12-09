import { fillLogin } from '../src/login/fillLogin';
import type { EyefinityLoginResponse } from '../src/messages';

// Runs on Eyefinity's sign-in page only. Asks the background for the login; the background hands it out only just after the
// front desk pressed Sync Eyefinity, and only once. The login is typed straight into the page and kept nowhere.
export default defineContentScript({
  matches: ['https://pm.eyefinity.com/Login*', 'https://pm.eyefinity.com/login*'],
  main() {
    browser.runtime
      .sendMessage({ type: 'EYEFINITY_LOGIN' })
      .then((answer: EyefinityLoginResponse | undefined) => {
        if (answer?.ok) fillLogin(document, answer.login);
      })
      .catch(() => undefined); // the background is not answering: the sign-in page stays as it is, for a person
  },
});
