jest.mock('../src/firebase', () => ({ db: { ref: jest.fn() } }));

const express = require('express');
const request = require('supertest');
const { db } = require('../src/firebase');
const ownPond = require('../src/middleware/ownPond');

function createApp(snapshot) {
  db.ref.mockReturnValue({ get: jest.fn().mockResolvedValue(snapshot) });

  const app = express();
  app.use((req, res, next) => {
    req.user = { uid: 'owner-1' };
    next();
  });
  app.get('/ponds/:pondId', ownPond, (req, res) => res.json(req.pond));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  return app;
}

describe('ownPond middleware', () => {
  test('allows the pond owner and attaches pond data', async () => {
    const app = createApp({
      exists: () => true,
      val: () => ({ ownerId: 'owner-1', name: 'Ao 1' }),
    });

    await request(app)
      .get('/ponds/pond-1')
      .expect(200, { id: 'pond-1', ownerId: 'owner-1', name: 'Ao 1' });
  });

  test('returns 404 when pond does not exist', async () => {
    const app = createApp({ exists: () => false, val: () => null });

    await request(app).get('/ponds/missing').expect(404, { error: 'Không tìm thấy ao' });
  });

  test('returns 403 when requester is not the pond owner', async () => {
    const app = createApp({
      exists: () => true,
      val: () => ({ ownerId: 'someone-else' }),
    });

    await request(app).get('/ponds/pond-1').expect(403, { error: 'Bạn không có quyền với ao này' });
  });
});
