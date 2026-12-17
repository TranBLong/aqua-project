const express = require('express');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');

const requireAuth = require('../middleware/auth');
const ownPond = require('../middleware/ownPond');
const { wrap } = require('../utils');

const router = express.Router();

// Nhận ảnh vào bộ nhớ tạm, không lưu file lên ổ đĩa Render.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Chỉ được upload file ảnh'));
    }
    cb(null, true);
  },
});

// POST /upload/ponds/:pondId/photo
// Upload ảnh ao lên Cloudinary.
router.post(
  '/ponds/:pondId/photo',
  requireAuth,
  ownPond,
  upload.single('photo'),
  wrap(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'Bạn chưa chọn ảnh' });
    }

    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: `aquafarm/ponds/${req.user.uid}`,
          public_id: req.pond.id,
          resource_type: 'image',
          overwrite: true,
        },
        (error, uploaded) => {
          if (error) return reject(error);
          resolve(uploaded);
        }
      );

      stream.end(req.file.buffer);
    });

    res.json({
      photoUrl: result.secure_url,
    });
  })
);

module.exports = router;
