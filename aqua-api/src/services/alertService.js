const { db } = require('../firebase');
const { notifyUser } = require('./pushService');

// Không áp dụng ngưỡng sinh học mặc định cho mọi loài thủy sản.
// Người dùng cấu hình đủ min/max cho từng ao trước khi phân loại.
const DEFAULT_THRESHOLDS = {
  phMin: null, phMax: null,
  doMin: null, doMax: null,
  tempMin: null, tempMax: null,
  turbidityMin: null, turbidityMax: null,
};

const METRICS = [
  { key: 'temp', label: 'Nhiệt độ', unit: '°C', min: 'tempMin', max: 'tempMax' },
  { key: 'ph', label: 'pH', unit: '', min: 'phMin', max: 'phMax' },
  { key: 'do', label: 'Oxy hòa tan', unit: ' mg/L', min: 'doMin', max: 'doMax' },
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
    const state = classify(reading[metric.key], thresholds[metric.min], thresholds[metric.max]);
    if (!state) return null;
    return { metric: metric.key, state, value: reading[metric.key],
      min: thresholds[metric.min], max: thresholds[metric.max] };
  }).filter(Boolean);
}

function stateMessage(metric, state, value, min, max) {
  const item = METRICS.find((m) => m.key === metric);
  const label = item?.label || metric;
  const unit = item?.unit || '';
  if (state === 'low') return `${label} thấp: ${value}${unit} (ngưỡng ${min}–${max})`;
  if (state === 'high') return `${label} cao: ${value}${unit} (ngưỡng ${min}–${max})`;
  return `${label} đã trở lại bình thường: ${value}${unit} (ngưỡng ${min}–${max})`;
}

async function writeAlert(pondId, alert, ts) {
  await db.ref(`alerts/${pondId}`).push({ ...alert, ts, read: false });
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
  // Lần đầu chỉ tạo trạng thái nền, tránh gửi thông báo giả khi khởi động.
  if (previousStatus == null) return;

  const type = `${item.metric}_${item.state}`;
  const message = stateMessage(item.metric, item.state, item.value, item.min, item.max);
  const event = {
    type,
    metric: item.metric,
    state: item.state,
    previousState: previousStatus,
    status: 'transition',
    value: item.value,
    threshold: item.state === 'low' ? item.min : item.state === 'high' ? item.max : null,
    min: item.min,
    max: item.max,
    message,
  };

  await writeAlert(pond.id, event, ts);
  const title = item.state === 'normal' ? `✅ ${pond.name}` : `⚠️ ${pond.name}`;
  await notifyUser(pond.ownerId, title, message, {
    pondId: pond.id, type, metric: item.metric, state: item.state,
  });
}

async function transitionDevice(pond, nextStatus, ts) {
  const ref = db.ref(`alertState/${pond.id}/device`);
  let previousStatus = null;
  const result = await ref.transaction((current) => {
    previousStatus = current?.status || null;
    if (previousStatus === nextStatus) return;
    return { status: nextStatus, updatedAt: ts };
  });
  if (!result.committed || previousStatus == null) return;

  const online = nextStatus === 'online';
  const type = online ? 'device_online' : 'device_offline';
  const message = online ? 'Thiết bị đã kết nối lại' : 'Thiết bị mất kết nối';
  await writeAlert(pond.id, {
    type, metric: 'device', state: nextStatus, previousState: previousStatus,
    status: 'transition', value: online ? 1 : 0, message,
  }, ts);
  await notifyUser(
    pond.ownerId,
    online ? `✅ ${pond.name}` : `⚠️ ${pond.name}`,
    message,
    { pondId: pond.id, type, state: nextStatus }
  );
}

async function processReading(pond, reading, ts) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(pond.thresholds || {}) };
  const states = evaluate(reading, thresholds);
  for (const item of states) await transitionMetric(pond, item, ts);
}

async function raiseOffline(pond, ts) {
  await transitionDevice(pond, 'offline', ts);
}

async function markDeviceOnline(pond, ts) {
  await transitionDevice(pond, 'online', ts);
}

module.exports = {
  DEFAULT_THRESHOLDS, METRICS, classify, evaluate,
  processReading, raiseOffline, markDeviceOnline,
  forgetPond: () => {},
};
