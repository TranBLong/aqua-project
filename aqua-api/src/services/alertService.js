const { db } = require('../firebase');
const { notifyUser } = require('./pushService');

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

function cacheKey(pondId, type) {
  return `${pondId}:${type}`;
}

async function readState(pondId, type) {
  const key = cacheKey(pondId, type);
  if (memory.has(key)) return memory.get(key);
  const snap = await db.ref(`alertState/${pondId}/${type}`).get();
  const state = snap.val() || { pushed: false, open: false };
  memory.set(key, state);
  return state;
}

function remember(pondId, type, state) {
  memory.set(cacheKey(pondId, type), state);
}

async function writeAlert(pondId, alert, ts) {
  await db.ref(`alerts/${pondId}`).push({ ...alert, ts, read: false });
}

async function onViolation(pond, alert, ts) {
  const before = await readState(pond.id, alert.type);
  if (before.pushed || before.open) return;

  const ref = db.ref(`alertState/${pond.id}/${alert.type}`);
  const result = await ref.transaction((cur) => {
    const state = cur || { pushed: false, open: false };
    if (state.pushed || state.open) return;
    return { pushed: true, open: true };
  });
  if (!result.committed) {
    remember(pond.id, alert.type, result.snapshot.val() || { pushed: true, open: true });
    return;
  }

  remember(pond.id, alert.type, { pushed: true, open: true });
  await writeAlert(pond.id, { ...alert, status: 'open' }, ts);
  await notifyUser(pond.ownerId, `⚠️ ${pond.name}`, alert.message, { pondId: pond.id, type: alert.type });
}

async function onRecover(pond, type, reading, ts) {
  const before = await readState(pond.id, type);
  if (!before.open) return;

  const ref = db.ref(`alertState/${pond.id}/${type}`);
  const result = await ref.transaction((cur) => {
    if (!cur || !cur.open) return;
    return { pushed: true, open: false };
  });
  if (!result.committed) {
    remember(pond.id, type, result.snapshot.val() || { pushed: true, open: false });
    return;
  }

  remember(pond.id, type, { pushed: true, open: false });
  await writeAlert(pond.id, {
    type,
    status: 'recovered',
    metric: reading?.metric || type,
    value: reading?.value ?? null,
    threshold: reading?.threshold ?? null,
    message: RECOVERY_MESSAGE[type] || 'Chỉ số đã trở lại ngưỡng cho phép',
  }, ts);
}

async function processReading(pond, reading, ts) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(pond.thresholds || {}) };
  const active = new Map(evaluate(reading, thresholds).map((a) => [a.type, a]));

  for (const type of TRACKED_TYPES) {
    if (active.has(type)) await onViolation(pond, active.get(type), ts);
    else {
      const sample = {
        metric: type === 'do_low' ? 'do' : type.split('_')[0],
        value: type.startsWith('ph') ? reading.ph
          : type === 'do_low' ? reading.do
          : type === 'temp_high' ? reading.temp
          : reading.turbidity,
        threshold: type === 'ph_low' ? thresholds.phMin
          : type === 'ph_high' ? thresholds.phMax
          : type === 'do_low' ? thresholds.doMin
          : type === 'temp_high' ? thresholds.tempMax
          : thresholds.turbidityMax,
      };
      await onRecover(pond, type, sample, ts);
    }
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

module.exports = { DEFAULT_THRESHOLDS, evaluate, processReading, raiseOffline, markDeviceOnline };