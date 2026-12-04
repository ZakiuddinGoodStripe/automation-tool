// A stand-in for dr-app-api's appointment-request endpoints, so the Pending tab can be demoed before they exist.
// Contract: appointment-web/src/api/contract.ts. Run: npm run mock-requests   (http://localhost:8788)
// Settings > Appointments service: URL http://localhost:8788, extension code: demo-code.
// Starts with one approved request. POST /dev/reset restores it.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8788);
const CODE = process.env.CODE ?? 'demo-code';
const TOKEN = 'mock-token';

const seed = () => [
  {
    id: 'req-1',
    status: 'approved',
    // An obviously fake patient, so searching the real EHR for it finds nobody.
    patient: { firstName: 'Chartfill', lastName: 'Zzztest', email: 'test@example.invalid', phone: '5550000000' },
    appointment: { type: 'Comprehensive Exam - New', provider: 'Bhuta, Priya', date: '2026-12-01', startTime: '09:00', endTime: '09:30' },
    intake: {
      dateOfBirth: '2000-01-01',
      reasonForVisit: 'Annual exam',
      medicalInsurance: { company: '', memberId: '' },
      visionInsurance: { company: 'VSP', memberId: 'X1' },
    },
  },
];
let requests = seed();

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(s || '{}'));
      } catch {
        resolve({});
      }
    });
  });

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method === 'POST' && url.pathname === '/dev/reset') {
    requests = seed();
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const b = await readBody(req);
    return b.role === 'Extension' && b.code === CODE ? send(res, 200, { token: TOKEN }) : send(res, 401, { error: 'bad_code' });
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { error: 'unauthorized' });

  if (req.method === 'GET' && url.pathname === '/api/appointment-requests') {
    const want = url.searchParams.get('status')?.split(',');
    return send(res, 200, { requests: requests.filter((r) => !want || want.includes(r.status)) });
  }
  const c = /^\/api\/appointment-requests\/([^/]+)\/cancelled$/.exec(url.pathname);
  if (req.method === 'POST' && c) {
    const r = requests.find((x) => x.id === decodeURIComponent(c[1]));
    if (!r) return send(res, 404, { error: 'not_found' });
    if (r.status !== 'cancel_in_ehr' && r.status !== 'cancelled') return send(res, 409, { error: 'not_cancelling' });
    r.status = 'cancelled';
    return send(res, 200, r);
  }
  const m = /^\/api\/appointment-requests\/([^/]+)\/scheduled$/.exec(url.pathname);
  if (req.method === 'POST' && m) {
    const r = requests.find((x) => x.id === decodeURIComponent(m[1]));
    if (!r) return send(res, 404, { error: 'not_found' });
    const b = await readBody(req);
    if (typeof b.externalAppointmentId !== 'string' || !b.externalAppointmentId) return send(res, 422, { error: 'externalAppointmentId_required' });
    if (r.status === 'scheduled' && r.externalAppointmentId === b.externalAppointmentId) return send(res, 200, r); // safe to repeat
    if (r.status !== 'approved' && r.status !== 'move_in_ehr') return send(res, 409, { error: 'not_approved' });
    r.status = 'scheduled';
    r.externalAppointmentId = b.externalAppointmentId;
    return send(res, 200, r);
  }
  send(res, 404, { error: 'not_found' });
}).listen(PORT, () => console.log(`mock appointment requests on http://localhost:${PORT} (code: ${CODE})`));
