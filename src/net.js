// Multiplayer transport layer:
// - Uses /api/room (Upstash Redis) when available
// - Falls back seamlessly to Local Multi-Tab Room (localStorage + BroadcastChannel) on static localhost
// Follows shared multiplayer contract: revision guard, actionId idempotency, visibility pause, backoff.

const LOCAL_PREFIX = 'cmt_local_room_';

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function makeToken() {
  return `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export class RoomClient {
  constructor({ onStateUpdate, onStatusChange }) {
    this.onStateUpdate = onStateUpdate;
    this.onStatusChange = onStatusChange;
    this.transport = 'auto'; // 'api' | 'local'
    this.roomCode = null;
    this.team = null;
    this.token = null;
    this.lastRevision = 0;
    this.pollTimer = null;
    this.backoffMs = 1500;
    this.channel = null;
    this.active = false;

    document.addEventListener('visibilitychange', () => {
      if (!this.active) return;
      if (document.hidden) {
        this.stopPolling();
      } else {
        this.syncNow();
        this.schedulePoll();
      }
    });
  }

  disconnect() {
    this.active = false;
    this.stopPolling();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    this.roomCode = null;
    this.team = null;
    this.token = null;
  }

  stopPolling() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async postApi(payload) {
    const res = await fetch('/api/room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.status === 404 || res.status === 405) {
      throw new Error('NO_API_BACKEND');
    }
    const data = await res.json();
    return { status: res.status, data };
  }

  async createRoom(initialState) {
    this.disconnect();
    try {
      const { data } = await this.postApi({ op: 'create', initialState });
      if (!data.ok) throw new Error(data.error || 'Nelze založit místnost.');
      this.transport = 'api';
      this.attachSession(data.roomCode, data.team, data.token, data.state, data.playersCount);
      return data;
    } catch (err) {
      if (err.message !== 'NO_API_BACKEND' && !String(err).includes('Failed to fetch')) {
        throw err;
      }
      // Local multi-tab fallback
      this.transport = 'local';
      const code = makeCode();
      const token = makeToken();
      const record = {
        code,
        tokens: { blue: token, red: null },
        state: initialState
      };
      localStorage.setItem(LOCAL_PREFIX + code, JSON.stringify(record));
      this.attachSession(code, 'blue', token, initialState, 1);
      return { ok: true, roomCode: code, team: 'blue', token, state: initialState, localFallback: true };
    }
  }

  async joinRoom(roomCode) {
    this.disconnect();
    const code = roomCode.trim().toUpperCase();
    const savedToken = sessionStorage.getItem(`cmt_tok_${code}`) || null;

    try {
      const { data } = await this.postApi({ op: 'join', roomCode: code, token: savedToken });
      if (!data.ok) throw new Error(data.error || 'Nelze se připojit.');
      this.transport = 'api';
      this.attachSession(data.roomCode, data.team, data.token, data.state, data.playersCount);
      return data;
    } catch (err) {
      if (err.message !== 'NO_API_BACKEND' && !String(err).includes('Failed to fetch')) {
        throw err;
      }
      // Local multi-tab fallback
      this.transport = 'local';
      const raw = localStorage.getItem(LOCAL_PREFIX + code);
      if (!raw) throw new Error('Lokální místnost s tímto kódem neexistuje.');
      const record = JSON.parse(raw);
      let team = 'red';
      let token = savedToken;
      if (savedToken && savedToken === record.tokens.blue) {
        team = 'blue';
      } else if (savedToken && savedToken === record.tokens.red) {
        team = 'red';
      } else if (!record.tokens.red) {
        token = makeToken();
        record.tokens.red = token;
        localStorage.setItem(LOCAL_PREFIX + code, JSON.stringify(record));
      } else {
        throw new Error('Místnost je už plná.');
      }
      this.attachSession(code, team, token, record.state, 2);
      if (this.channel) {
        this.channel.postMessage({ type: 'joined', playersCount: 2, state: record.state });
      }
      return { ok: true, roomCode: code, team, token, state: record.state, localFallback: true };
    }
  }

  attachSession(roomCode, team, token, state, playersCount) {
    this.roomCode = roomCode;
    this.team = team;
    this.token = token;
    this.lastRevision = state.revision || 1;
    this.active = true;
    this.backoffMs = 1500;
    sessionStorage.setItem(`cmt_tok_${roomCode}`, token);

    if (this.transport === 'local' && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`cmt_room_${roomCode}`);
      this.channel.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.state && msg.state.revision > this.lastRevision) {
          this.lastRevision = msg.state.revision;
          this.onStateUpdate(msg.state, msg.events || []);
        }
        if (msg.playersCount) {
          this.emitStatus(msg.playersCount);
        }
      };
    }

    this.emitStatus(playersCount);
    this.schedulePoll();
  }

  emitStatus(playersCount, errorText = null) {
    if (errorText) {
      this.onStatusChange({ online: false, label: errorText });
      return;
    }
    const modeTag = this.transport === 'local' ? 'Tab-Sync' : 'Online';
    const waiting = playersCount < 2 ? ' (čeká na soupeře)' : '';
    this.onStatusChange({
      online: true,
      label: `${modeTag} · ${this.roomCode} · ${this.team === 'blue' ? 'MODRÝ' : 'ČERVENÝ'}${waiting}`
    });
  }

  schedulePoll() {
    this.stopPolling();
    if (!this.active || document.hidden) return;
    this.pollTimer = setTimeout(async () => {
      await this.syncNow();
      this.schedulePoll();
    }, this.backoffMs);
  }

  async syncNow() {
    if (!this.active) return;
    if (this.transport === 'local') {
      const raw = localStorage.getItem(LOCAL_PREFIX + this.roomCode);
      if (!raw) return;
      const record = JSON.parse(raw);
      const playersCount = record.tokens.red ? 2 : 1;
      this.emitStatus(playersCount);
      if (record.state.revision > this.lastRevision) {
        this.lastRevision = record.state.revision;
        this.onStateUpdate(record.state, []);
      }
      return;
    }

    try {
      const { data } = await this.postApi({
        op: 'sync',
        roomCode: this.roomCode,
        sinceRevision: this.lastRevision
      });
      if (!data.ok) return;
      this.backoffMs = 1500;
      this.emitStatus(data.playersCount);
      if (!data.unchanged && data.state && data.state.revision > this.lastRevision) {
        this.lastRevision = data.state.revision;
        this.onStateUpdate(data.state, []);
      }
    } catch {
      this.backoffMs = Math.min(4000, this.backoffMs * 1.5);
      this.emitStatus(2, 'Znovu připojuji…');
    }
  }

  async commitState(nextState, expectedRevision, actionId, events = []) {
    if (!this.active) return { ok: true, state: nextState };

    if (this.transport === 'local') {
      const raw = localStorage.getItem(LOCAL_PREFIX + this.roomCode);
      if (!raw) return { ok: false, error: 'Místnost nenalezena.' };
      const record = JSON.parse(raw);
      if (record.state.revision !== expectedRevision) {
        this.lastRevision = record.state.revision;
        return { ok: false, conflict: true, state: record.state };
      }
      record.state = nextState;
      localStorage.setItem(LOCAL_PREFIX + this.roomCode, JSON.stringify(record));
      this.lastRevision = nextState.revision;
      if (this.channel) {
        this.channel.postMessage({
          type: 'state',
          state: nextState,
          events,
          playersCount: record.tokens.red ? 2 : 1
        });
      }
      return { ok: true, state: nextState };
    }

    const { data } = await this.postApi({
      op: 'commit',
      roomCode: this.roomCode,
      token: this.token,
      expectedRevision,
      actionId,
      nextState
    });
    if (data.ok && data.state) {
      this.lastRevision = data.state.revision;
    } else if (data.conflict && data.state) {
      this.lastRevision = data.state.revision;
    }
    return data;
  }
}
