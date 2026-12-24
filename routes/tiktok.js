// routes/tiktok.js
const express = require('express');
const router = express.Router();
const tiktokController = require('../controllers/tiktokController');
const { requireLookupAccess } = require('../utils/accessGate');

// GET /:username/tiktok
router.get('/:username/tiktok', requireLookupAccess, tiktokController.fetchTikTokData);

module.exports = router;
