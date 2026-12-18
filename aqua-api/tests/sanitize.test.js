jest.mock('../src/firebase', () => ({ db: {} }));
jest.mock('../src/config', () => ({}));
jest.mock('../src/services/pondCache', () => ({}));
jest.mock('../src/services/alertService', () => ({}));

const { sanitize } = require('../src/services/sensorService');

describe('sanitize', () => {
  test('returns null for invalid sensor data', () => {
    expect(sanitize(null)).toBeNull();
    expect(sanitize({ temp: 20, ph: 7 })).toBeNull();
    expect(sanitize({ temp: '20', ph: 7, do: 6 })).toBeNull();
  });

  test('keeps valid readings and normalizes optional fields', () => {
    expect(sanitize({ temp: 25, ph: 7.2, do: 6.5, pump: 1, mode: 'manual' })).toEqual({
      temp: 25,
      hum: null,
      ph: 7.2,
      do: 6.5,
      turbidity: null,
      pump: true,
      aerator: false,
      feeder: false,
      mode: 'manual',
      deviceAlert: false,
      uptime: null,
    });
  });
});
