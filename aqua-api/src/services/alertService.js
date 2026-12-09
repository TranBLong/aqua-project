const { db } = require('../firebase');
const { notifyUser } = require('./pushService');

const DEFAULT_THRESHOLDS = {
  tempMin: null,
  tempMax: null,
  phMin: null,
  phMax: null,
  doMin: null,
  doMax: null,
  turbidityMin: null,
  turbidityMax: null,
};

const METRICS = [
  { key: 'temp', label: 'Nhiệt độ', unit: '°C', min: 'tempMin', max: 'tempMax' },
  { key: 'ph', label: 'pH', unit: '', min: 'phMin', max: 'phMax' },
  { key: 'do', label: 'Oxy hòa tan', unit: 'mg/L', min: 'doMin', max: 'doMax' },
  { key: 'turbidity', label: 'Độ đục', unit: '%', min: 'turbidityMin', max: 'turbidityMax' },
];

function classify(value, min, max) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (value < min) return 'low';
  if (value > max) return 'high';
  return 'normal';
}

function evaluate(reading, thresholds) {
  return METRICS.map((metric) => {
    const state = classify(
      reading[metric.key],
      thresholds[metric.min],
      thresholds[metric.max]
    );
    if (!state) return null;
    return {
      metric: metric.key,
      state,
      value: reading[metric.key],
      min: thresholds[metric.min],
      max: thresholds[metric.max],
    };
  }).filter(Boolean);
}

function stateMessage(metricKey, state, value, min, max) {
  const metric = METRICS.find((item) => item.key === metricKey);
  if (!metric) return `${metricKey} đã thay đổi trạng thái`;

  if (state === 'normal') {
    return `${metric.label} đã trở lại bình thường: ${value}${metric.unit ? ` ${metric.unit}` : ''}`;
  }
  const range = `${min}${metric.unit ? `–${max} ${metric.unit}` : '–' + max}`;
  return `${metric.label} đang ở mức ${state === 'low' ? 'thấp' : 'cao'}: ${value}${metric.unit ? ` ${metric.unit}` : ''} (ngưỡng ${range})`;
}

async function transitionMetric(pond, item, ts) {
  const ref = db.ref(`alertState/${pond.id}/metrics/${item.metric}`);
  let previousStatus = null;

  const result = await ref.transaction((current) => {
    previousStatus = current?.status || null;
    if (previousStatus === item.state) return;
    return {
      status: item.state,
      value: item.value,
      min: item.min,
      max: item.max,
      updatedAt: ts,
    };
  });

  if (!result.committed) return;
  if (previousStatus === null) return;

  const type = `${item.metric}_${item.state}`;
  const message = stateMessage(item.metric, item.state, item.value, item.min, item.max);
  const alert = {
    type,
    metric: item.metric,
    state: item.state,
    previousState: previousStatus,
    status: 'transition',
    value: item.value,
    min: item.min,
    max: item.max,
    message,
  };

  await db.ref(`alerts/${pond.id}`).push({ ...alert, ts, read: false });
  await notifyUser(
    pond.ownerId,
    item.state === 'normal' ? `✅ ${pond.name}` : `⚠️ ${pond.name}`,
    message,
    {
      pondId: pond.id,
      type,
      metric: item.metric,
      state: item.state,
    }
  );
}

async function transitionDevice(pond, status, ts) {
  const ref = db.ref(`alertState/${pond.id}/device`);
  let previousStatus = null;

  const result = await ref.transaction((current) => {
    previousStatus = current?.status || null;
    if (previousStatus === status) return;
    return { status, updatedAt: ts };
  });

  if (!result.committed) return;
  if (previousStatus === null) return;

  const type = status === 'offline' ? 'device_offline' : 'device_online';
  const message = status === 'offline' ? 'Thiết bị mất kết nối' : 'Thiết bị đã kết nối lại';
  await db.ref(`alerts/${pond.id}`).push({
    type,
    metric: 'device',
    state: status,
    previousState: previousStatus,
    status: 'transition',
    message,
    ts,
    read: false,
  });
  await notifyUser(
    pond.ownerId,
    status === 'online' ? `✅ ${pond.name}` : `⚠️ ${pond.name}`,
    message,
    { pondId: pond.id, type, state: status }
  );
}

async function processReading(pond, reading, ts) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(pond.thresholds || {}) };
  const states = evaluate(reading, thresholds);
  for (const item of states) {
    await transitionMetric(pond, item, ts);
  }
}

async function raiseOffline(pond, ts) {
  await transitionDevice(pond, 'offline', ts);
}

async function markDeviceOnline(pond, ts) {
  await transitionDevice(pond, 'online', ts);
}

function forgetPond() {}

module.exports = {
  DEFAULT_THRESHOLDS,
  evaluate,
  classify,
  processReading,
  raiseOffline,
  markDeviceOnline,
  forgetPond,
};
