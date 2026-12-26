// The production build that also trusts a web app on this computer (localhost:5173). Never what the store gets.
import { build } from 'wxt';

process.env.WXT_LOCAL_WEBAPP = '1';
await build();
