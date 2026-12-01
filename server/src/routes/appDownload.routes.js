const router = require('express').Router();
const { StoredFile } = require('../models');
const { publicReportLimiter } = require('../middleware/rateLimit');

// The Android app (Flutter) - the login page's "Download Android app" link.
// The APK is kept in the database (StoredFile 'app/VelixaLIMS.apk'), so a new
// version is published by uploading it (mobile_app/publish-apk.js)
// without redeploying the website.
const APK_PATH = 'app/VelixaLIMS.apk';

router.get('/android', publicReportLimiter, async (req, res) => {
  const file = await StoredFile.findOne({ where: { path: APK_PATH } });
  if (!file) return res.status(404).send('The Android app is not available yet.');
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="VelixaLIMS.apk"');
  res.setHeader('Cache-Control', 'no-cache');
  return res.send(file.data);
});

module.exports = { router, APK_PATH };
