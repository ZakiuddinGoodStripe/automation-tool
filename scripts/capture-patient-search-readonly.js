// READ-ONLY observer for the request Eyefinity makes when the operator searches for a patient.
// Paste into the console (F12 > Console) on the Eyefinity page, then search for a patient the normal way
// (for example in New appointment: type a last name in the patient search boxes). Then run: __chartfillReport()
// It only WATCHES the page's own requests: it sends nothing, clicks nothing, changes nothing.
// It reports method, path, the NAMES of query/body fields and the NAMES and types of response fields.
// It never prints what you typed or any patient value, so the output is safe to paste back.
(() => {
  if (window.__chartfillSeen) return console.log('Already watching. Search, then run __chartfillReport().');
  const seen = (window.__chartfillSeen = []);
  const shape = (v, depth = 0) => {
    if (Array.isArray(v)) return { array: v.length, item: v.length && depth < 3 ? shape(v[0], depth + 1) : null };
    if (v && typeof v === 'object') {
      if (depth >= 3) return 'object';
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]));
    }
    return v === null ? 'null' : typeof v;
  };
  const keysOf = (body) => {
    try {
      if (typeof body === 'string') {
        if (body.trim().startsWith('{')) return { json: shape(JSON.parse(body)) };
        return { form: [...new URLSearchParams(body).keys()] };
      }
    } catch { /* not parseable */ }
    return body ? { kind: Object.prototype.toString.call(body) } : null;
  };
  const note = (method, rawUrl, body, status, text) => {
    let u; try { u = new URL(rawUrl, location.href); } catch { return; }
    if (u.origin !== location.origin || !/\/api\//i.test(u.pathname)) return;
    let resp = null; try { resp = shape(JSON.parse(text)); } catch { resp = 'not JSON'; }
    seen.push({
      method, path: u.pathname.replace(/\/office\/[^/]+\//, '/office/{office}/'), queryFields: [...u.searchParams.keys()],
      requestBody: keysOf(body), status, response: resp,
    });
  };
  const xo = XMLHttpRequest.prototype.open, xs = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, url, ...r) { this.__cf = { m, url }; return xo.call(this, m, url, ...r); };
  XMLHttpRequest.prototype.send = function (body) {
    this.addEventListener('loadend', () => { try { note(this.__cf.m, this.__cf.url, body, this.status, this.responseText); } catch {} });
    return xs.call(this, body);
  };
  const of = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input.url, m = (init && init.method) || 'GET';
    return of.apply(this, arguments).then((res) => {
      res.clone().text().then((t) => note(m, url, init && init.body, res.status, t)).catch(() => {});
      return res;
    });
  };
  window.__chartfillReport = () => console.log(JSON.stringify(seen, null, 2));
  console.log('Watching. Search for a patient now, then run __chartfillReport() and paste the output back.');
})();
