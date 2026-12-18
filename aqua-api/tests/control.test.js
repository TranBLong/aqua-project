const { validateControlBody } = require('../src/utils/control');

describe('validateControlBody', () => {
  test('accepts supported device and boolean state', () => {
    expect(validateControlBody({ device: 'pump', state: true })).toBe('pump:1');
    expect(validateControlBody({ device: 'feeder', state: false })).toBe('feeder:0');
  });

  test('accepts supported mode', () => {
    expect(validateControlBody({ mode: 'auto' })).toBe('mode:auto');
    expect(validateControlBody({ mode: 'manual' })).toBe('mode:manual');
  });

  test.each([
    [{ device: 'light', state: true }, 'device phải thuộc: pump, aerator, feeder'],
    [{ device: 'pump', state: 'true' }, 'state phải là true/false'],
    [{ mode: 'scheduled' }, 'mode phải là "auto" hoặc "manual"'],
    [{ mode: 'auto', device: 'pump', state: true }, 'Chỉ gửi mode hoặc device/state'],
  ])('rejects invalid body %j', (body, message) => {
    expect(() => validateControlBody(body)).toThrow(message);
  });

  test.each([undefined, null, [], 'invalid'])('rejects non-object body %j', (body) => {
    expect(() => validateControlBody(body)).toThrow('Dữ liệu điều khiển không hợp lệ');
  });
});
