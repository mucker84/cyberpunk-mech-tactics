// Vercel Serverless Multiplayer Room API using shared Upstash Redis REST API
// Prefix: cmt:room:<CODE>, TTL: 7200s, atomic CAS via Lua EVAL

const TTL_SECONDS = 7200;

async function redisCmd(commandArray) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error('Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commandArray)
  });
  if (!res.ok) {
    throw new Error(`Upstash HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  return json.result;
}

function randomCode(len = 4) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function randomToken() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

// Atomic compare-and-swap update in Redis so stale revisions never overwrite newer state
const LUA_CAS_SET = `
local key = KEYS[1]
local expectedRev = tonumber(ARGV[1])
local newPayload = ARGV[2]
local ttl = tonumber(ARGV[3])
local cur = redis.call('GET', key)
if not cur then
  return 'NOT_FOUND'
end
local decoded = cjson.decode(cur)
if tonumber(decoded.state.revision) ~= expectedRev then
  return 'CONFLICT'
end
redis.call('SET', key, newPayload, 'EX', ttl)
return 'OK'
`;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { op } = body;

    if (op === 'create') {
      const code = randomCode(4);
      const blueToken = randomToken();
      const record = {
        code,
        tokens: { blue: blueToken, red: null },
        state: body.initialState,
        updatedAt: Date.now()
      };
      await redisCmd(['SET', `cmt:room:${code}`, JSON.stringify(record), 'EX', TTL_SECONDS]);
      return res.status(200).json({
        ok: true,
        roomCode: code,
        team: 'blue',
        token: blueToken,
        playersCount: 1,
        state: record.state
      });
    }

    const code = String(body.roomCode || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ ok: false, error: 'Chybí kód místnosti.' });
    const key = `cmt:room:${code}`;

    if (op === 'join') {
      const raw = await redisCmd(['GET', key]);
      if (!raw) return res.status(404).json({ ok: false, error: 'Místnost neexistuje.' });
      const record = JSON.parse(raw);

      if (body.token && body.token === record.tokens.blue) {
        return res.status(200).json({
          ok: true,
          roomCode: code,
          team: 'blue',
          token: body.token,
          playersCount: record.tokens.red ? 2 : 1,
          state: record.state
        });
      }
      if (body.token && body.token === record.tokens.red) {
        return res.status(200).json({
          ok: true,
          roomCode: code,
          team: 'red',
          token: body.token,
          playersCount: 2,
          state: record.state
        });
      }
      if (record.tokens.red) {
        return res.status(409).json({ ok: false, error: 'Místnost je už plná.' });
      }

      const redToken = randomToken();
      record.tokens.red = redToken;
      record.updatedAt = Date.now();
      await redisCmd(['SET', key, JSON.stringify(record), 'EX', TTL_SECONDS]);
      return res.status(200).json({
        ok: true,
        roomCode: code,
        team: 'red',
        token: redToken,
        playersCount: 2,
        state: record.state
      });
    }

    if (op === 'sync') {
      const raw = await redisCmd(['GET', key]);
      if (!raw) return res.status(404).json({ ok: false, error: 'Místnost vypršela.' });
      const record = JSON.parse(raw);
      const playersCount = record.tokens.red ? 2 : 1;
      if (typeof body.sinceRevision === 'number' && record.state.revision <= body.sinceRevision) {
        return res.status(200).json({
          ok: true,
          unchanged: true,
          revision: record.state.revision,
          playersCount
        });
      }
      return res.status(200).json({
        ok: true,
        unchanged: false,
        playersCount,
        state: record.state
      });
    }

    if (op === 'commit') {
      const raw = await redisCmd(['GET', key]);
      if (!raw) return res.status(404).json({ ok: false, error: 'Místnost vypršela.' });
      const record = JSON.parse(raw);

      const expectedTeam = record.state.activeTeam;
      if (body.token !== record.tokens[expectedTeam]) {
        return res.status(403).json({ ok: false, error: 'Nejsi na tahu nebo neplatný token.' });
      }

      if (body.actionId && record.state.appliedActionIds?.includes(body.actionId)) {
        return res.status(200).json({ ok: true, duplicate: true, state: record.state });
      }

      const expectedRev = Number(body.expectedRevision);
      record.state = body.nextState;
      record.updatedAt = Date.now();

      const casRes = await redisCmd([
        'EVAL',
        LUA_CAS_SET,
        1,
        key,
        String(expectedRev),
        JSON.stringify(record),
        String(TTL_SECONDS)
      ]);

      if (casRes === 'CONFLICT') {
        const latestRaw = await redisCmd(['GET', key]);
        const latest = latestRaw ? JSON.parse(latestRaw).state : null;
        return res.status(409).json({ ok: false, conflict: true, state: latest });
      }

      return res.status(200).json({
        ok: true,
        playersCount: record.tokens.red ? 2 : 1,
        state: record.state
      });
    }

    return res.status(400).json({ ok: false, error: 'Neznámá operace.' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Server error' });
  }
}
