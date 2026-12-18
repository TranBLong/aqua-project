const { HttpError } = require('../utils');

const DEVICES = ['pump', 'aerator', 'feeder'];
const MODES = ['auto', 'manual'];

function validateControlBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Dữ liệu điều khiển không hợp lệ');
  }

  const { device, state, mode } = body;
  if (mode !== undefined) {
    if (!MODES.includes(mode)) throw new HttpError(400, 'mode phải là "auto" hoặc "manual"');
    if (device !== undefined || state !== undefined) {
      throw new HttpError(400, 'Chỉ gửi mode hoặc device/state');
    }
    return `mode:${mode}`;
  }

  if (!DEVICES.includes(device)) {
    throw new HttpError(400, `device phải thuộc: ${DEVICES.join(', ')}`);
  }
  if (typeof state !== 'boolean') throw new HttpError(400, 'state phải là true/false');
  return `${device}:${state ? 1 : 0}`;
}

module.exports = { validateControlBody };
