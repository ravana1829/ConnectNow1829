/* Uploads for chat photos / videos / GIFs, and GIF search. Gmail accounts only. */
const router = require('express').Router();
const express = require('express');
const rateLimit = require('express-rate-limit');
const { auth } = require('../middleware');
const { isGmail, saveUpload, searchGifs } = require('../lib/media');

router.use(auth);
router.use((req, res, next) => (isGmail(req.user.id) ? next() : res.status(403).json({ error: 'Photos, videos and GIFs are for Gmail accounts.' })));

const uploadLimiter = rateLimit({ windowMs: 10 * 60e3, limit: 30, message: { error: 'Too many uploads. Please wait a few minutes.' }, keyGenerator: (req) => 'm' + req.user.id, validate: false });
const gifLimiter = rateLimit({ windowMs: 60e3, limit: 40, message: { error: 'Too many GIF searches. Wait a moment.' }, keyGenerator: (req) => 'g' + req.user.id, validate: false });

// The file is sent as the raw request body (no form encoding). ?scope=chat|video|group|live&only=gif
router.post('/', uploadLimiter, express.raw({ type: () => true, limit: '26mb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No file received' });
  const r = saveUpload(req.user.id, req.body, String(req.query.scope || 'chat'), req.query.only === 'gif' ? 'gif' : null);
  if (r.error) return res.status(400).json(r);
  res.status(201).json(r);
});

router.get('/gifs', gifLimiter, async (req, res) => {
  try {
    const gifs = await searchGifs(req.query.q);
    if (!gifs) return res.json({ enabled: false, gifs: [] });
    res.json({ enabled: true, gifs });
  } catch { res.status(502).json({ error: 'GIF search is not working right now' }); }
});

module.exports = router;
