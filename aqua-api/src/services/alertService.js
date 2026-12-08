const { db } = require('../firebase');
const { notifyUser } = require('./pushService');
const cfg = require('../config');

const DEFAULT_THRESHOLDS = { phMin: 6.5, phMax: 8.5, doMin: 4.0, tempMax: 35, turbidityMax: 70 };

const RECOVERY_MESSAGE = {
  ph_low: 'pH đã trở lại ngưỡng cho phép',
  ph_high: 'pH đã trở lại ngưỡng cho phép',
  do_low: 'Oxy hòa tan đã trở lại ngưỡng cho phép',
  temp_high: 'Nhiệt độ đã trở lại ngưỡng cho phép',
  turbidity_high: 'Độ đục đã trở lại ngưỡng cho phép',
  device_offline: 'Thiết bị đã kết nối lại',
};

const TRACKED_TYPES = Object.keys(RECOVERY_MESSAGE).filter((t) => t !== 'device_offline');

function evaluate(r, t) {
  const out = [];
  const ok = (v) => Number.isFinite(v);
  if (ok(r.ph) && r.ph < t.phMin)
    out.push({ type: 'ph_low', metric: 'ph', value: r.ph, threshold: t.phMin, message: `pH thấp: ${r.ph} (ngưỡng ${t.phMin})` });
  if (ok(r.ph) && r.ph > t.phMax)
    out.push({ type: 'ph_high', metric: 'ph', value: r.ph, threshold: t.phMax, message: `pH cao: ${r.ph} (ngưỡng ${t.phMax})` });
  if (ok(r.do) && r.do < t.doMin)
    out.push({ type: 'do_low', metric: 'do', value: r.do, threshold: t.doMin, message: `Oxy hòa tan thấp: ${r.do} mg/L (ngưỡng ${t.doMin})` });
  if (ok(r.temp) && r.temp > t.tempMax)
    out.push({ type: 'temp_high', metric: 'temp', value: r.temp, threshold: t.tempMax, message: `Nhiệt độ cao: ${r.temp}°C (ngưỡng ${t.tempMax})` });
  if (ok(r.turbidity) && r.turbidity > t.turbidityMax)
    out.push({ type: 'turbidity_high', metric: 'turbidity', value: r.turbidity, threshold: t.turbidityMax, message: `Nước đục: ${r.turbidity}% (ngưỡng ${t.turbidityMax})` });
  return out;
}

const memory = new Map();

async function readState(pondId, type) {
  const key = `${pondId}:${type}`;
  if (memory.has(key)) return memory.get(key);
  const snap = await db.ref(`alertState/${pondId}/${type}`).get();
  const val = snap.val() || {};
  const state = {
    open: !!val.open,
    lastAt: typeof val.lastAt === 'number' ? val.lastAt : null,
  };
  memory.set(key, state);
  return state;
}

function remember(pondId, type, state) {
  memory.set(`${pondId}:${type}`, {
    open: !!state.open,
    lastAt: typeof state.lastAt === 'number' ? state.lastAt : null,
  });
}

function forgetPond(pondId) {
  const prefix = `${pondId}:`;
  for (const key of memory.keys()) {
    if (key.startsWith(prefix)) memory.delete(key);
  }
}

async function writeAlert(pondId, alert, ts) {
  await db.ref(`alerts/${pondId}`).push({ ...alert, ts, read: false });
}

async function onViolation(pond, alert, ts) {
  const before = await readState(pond.id, alert.type);
  if (before.open) return;
  if (before.lastAt != null && (ts - before.lastAt) < cfg.alertCooldownMs) return;

  const ref = db.ref(`alertState/${pond.id}/${alert.type}`);
  const result = await ref.transaction((cur) => {
    const open = !!(cur && cur.open);
    const lastAt = cur && typeof cur.lastAt === 'number' ? cur.lastAt : null;
    if (open) return;
    if (lastAt != null && (ts - lastAt) < cfg.alertCooldownMs) return;
    return { open: true, lastAt: ts };
  });
  if (!result.committed) {
    const val = result.snapshot.val() || {};
    remember(pond.id, alert.type, {
      open: !!val.open,
      lastAt: typeof val.lastAt === 'number' ? val.lastAt : null,
    });
    return;
  }

  remember(pond.id, alert.type, { open: true, lastAt: ts });
  await writeAlert(pond.id, { ...alert, status: 'open' }, ts);
  await notifyUser(pond.ownerId, `⚠️ ${pond.name}`, alert.message, { pondId: pond.id, type: alert.type });
}

async function onRecover(pond, type, reading, ts) {
  const before = await readState(pond.id, type);
  if (!before.open) return;

  const ref = db.ref(`alertState/${pond.id}/${type}`);
  const result = await ref.transaction((cur) => {
    if (cur == null) return;
    if (!cur.open) return;
    return {
      open: false,
      lastAt: typeof cur.lastAt === 'number' ? cur.lastAt : null,
    };
  });
  if (!result.committed) {
    const val = result.snapshot.val() || {};
    remember(pond.id, type, {
      open: !!val.open,
      lastAt: typeof val.lastAt === 'number' ? val.lastAt : before.lastAt,
    });
    return;
  }

  const committed = result.snapshot.val() || {};
  remember(pond.id, type, {
    open: false,
    lastAt: typeof committed.lastAt === 'number' ? committed.lastAt : before.lastAt,
  });

  await writeAlert(pond.id, {
    type,
    status: 'recovered',
    metric: reading?.metric || type,
    value: reading?.value ?? null,
    threshold: reading?.threshold ?? null,
    message: RECOVERY_MESSAGE[type] || 'Chỉ số đã trở lại ngưỡng cho phép',
  }, ts);
}

function sampleFor(type, reading, thresholds) {
  if (type === 'ph_low' || type === 'ph_high') {
    return { metric: 'ph', value: reading.ph, threshold: type === 'ph_low' ? thresholds.phMin : thresholds.phMax };
  }
  if (type === 'do_low') return { metric: 'do', value: reading.do, threshold: thresholds.doMin };
  if (type === 'temp_high') return { metric: 'temp', value: reading.temp, threshold: thresholds.tempMax };
  return { metric: 'turbidity', value: reading.turbidity, threshold: thresholds.turbidityMax };
}

async function processReading(pond, reading, ts) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(pond.thresholds || {}) };
  const active = new Map(evaluate(reading, thresholds).map((a) => [a.type, a]));

  for (const type of TRACKED_TYPES) {
    if (active.has(type)) await onViolation(pond, active.get(type), ts);
    else await onRecover(pond, type, sampleFor(type, reading, thresholds), ts);
  }
}

async function raiseOffline(pond, ts) {
  await onViolation(pond, {
    type: 'device_offline',
    metric: 'device',
    value: 0,
    threshold: 0,
    message: 'Thiết bị mất kết nối',
  }, ts);
}

async function markDeviceOnline(pond, ts) {
  await onRecover(pond, 'device_offline', { metric: 'device', value: 1, threshold: 0 }, ts);
}

module.exports = { DEFAULT_THRESHOLDS, evaluate, processReading, raiseOffline, markDeviceOnline, forgetPond };