import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { newId, nowIso, todayIn } from './util.js';

const emptyState = () => ({
  tasks: {},
  approvals: {},
  messages: [],
  agents: {},
  activity: [],
  stats: { day: null, runs: 0, costUsd: 0, extraRuns: 0, extraCostUsd: 0, totalRuns: 0, totalCostUsd: 0 },
  settings: { paused: false },
  director: { status: 'idle', since: null, lastHeartbeatAt: null, note: null },
});

const MAX_ACTIVITY = 400;
const MAX_MESSAGES = 500;

/** 状態を data/state.json に保存し、変更を購読者（ダッシュボード）に通知する */
export class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    this.runsDir = path.join(dataDir, 'runs');
    fs.mkdirSync(this.runsDir, { recursive: true });
    this.file = path.join(dataDir, 'state.json');
    this.eventsFile = path.join(dataDir, 'events.jsonl');
    this.state = emptyState();
    if (fs.existsSync(this.file)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        const base = emptyState();
        this.state = { ...base, ...loaded, stats: { ...base.stats, ...loaded.stats }, settings: { ...base.settings, ...loaded.settings }, director: { ...base.director, ...loaded.director } };
      } catch (e) {
        fs.copyFileSync(this.file, `${this.file}.broken-${Date.now()}`);
      }
    }
    this._saveTimer = null;
  }

  close() { this.closed = true; }

  changed() {
    if (!this._saveTimer && !this.closed) {
      this._saveTimer = setTimeout(() => { this._saveTimer = null; this.save(); }, 250);
    }
    this.emit('change');
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }

  flush() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this.save();
  }

  log(type, message, meta = {}) {
    const entry = { id: newId('ev'), at: nowIso(), type, message, ...meta };
    this.state.activity.push(entry);
    if (this.state.activity.length > MAX_ACTIVITY) this.state.activity.splice(0, this.state.activity.length - MAX_ACTIVITY);
    if (!this.closed) fs.appendFile(this.eventsFile, JSON.stringify(entry) + '\n', () => {});
    this.emit('activity', entry);
    this.changed();
    return entry;
  }

  addMessage(role, text, meta = {}) {
    const msg = { id: newId('msg'), at: nowIso(), role, text, ...meta };
    this.state.messages.push(msg);
    if (this.state.messages.length > MAX_MESSAGES) this.state.messages.splice(0, this.state.messages.length - MAX_MESSAGES);
    this.changed();
    return msg;
  }

  rollDay(timeZone) {
    const d = todayIn(timeZone);
    const s = this.state.stats;
    if (s.day !== d) {
      Object.assign(s, { day: d, runs: 0, costUsd: 0, extraRuns: 0, extraCostUsd: 0 });
      this.changed();
    }
  }

  snapshot() {
    return this.state;
  }
}
