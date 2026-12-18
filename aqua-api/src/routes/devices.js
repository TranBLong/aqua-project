const express = require('express');
const rateLimit = require('express-rate-limit');
const { db } = require('../firebase');
const { HttpError, wrap } = require('../utils');
const { validateControlBody } = require('../utils/control');
const mqttService = require('../services/mqttService');
const feedingService = require('../services/feedingService');

const router = express.Router({ mergeParams: true });
const controlLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (req) => req.user.uid,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Bạn đã gửi quá nhiều lệnh điều khiển. Vui lòng thử lại sau một phút.' },
});

// POST /ponds/:pondId/control
//   { "device": "pump" | "aerator" | "feeder", "state": true|false }
//   { "mode": "auto" | "manual" }
router.post('/control', controlLimiter, wrap(async (req, res) => {
  const { pondId } = req.params;
  const command = validateControlBody(req.body);

  const latest = (await db.ref(`pondsLatest/${pondId}`).get()).val();
  if (!latest || latest.online !== true) throw new HttpError(409, 'Thiết bị đang offline');

  if (command === 'feeder:1') await feedingService.feed(pondId, 'manual', req.user.uid);
  else await mqttService.publishControl(pondId, command);

  res.status(202).json({ sent: command });
}));

// GET /ponds/:pondId/devices - trạng thái thiết bị (đọc từ latest)
router.get('/devices', wrap(async (req, res) => {
  const l = (await db.ref(`pondsLatest/${req.params.pondId}`).get()).val() || {};
  res.json({
    online: !!l.online,
    mode: l.mode || 'auto',
    devices: { pump: !!l.pump, aerator: !!l.aerator, feeder: !!l.feeder },
    updatedAt: l.ts || null,
  });
}));

module.exports = router;
