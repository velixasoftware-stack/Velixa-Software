#!/usr/bin/env node
/**
 * Publishes the Android app: uploads the built APK into the LIMS database
 * (StoredFile "app/VelixaLIMS.apk"), which the login page's
 * "Download Android app" link serves (GET /api/app/android).
 *
 *   node mobile_app/publish-apk.js            -> LOCAL database (server/.env)
 *   node mobile_app/publish-apk.js --live     -> LIVE database (server/.env.live.bak)
 *
 * Build first:  cd mobile_app && flutter build apk --release
 */
const path = require('path');
const fs = require('fs');

const live = process.argv.includes('--live');
const serverDir = path.join(__dirname, '..', 'server');
require(path.join(serverDir, 'node_modules', 'dotenv')).config({ path: path.join(serverDir, live ? '.env.live.bak' : '.env'), override: true });
const { sequelize, StoredFile } = require(path.join(serverDir, 'src', 'models'));

const APK = path.join(__dirname, 'build', 'app', 'outputs', 'flutter-apk', 'app-release.apk');

(async () => {
  if (!fs.existsSync(APK)) throw new Error(`No APK at ${APK} - run "flutter build apk --release" first`);
  const data = fs.readFileSync(APK);
  // A ~60 MB upload outlasts Supabase's default statement timeout - lift it
  // for this one transaction only.
  await sequelize.transaction(async (transaction) => {
    await sequelize.query("SET LOCAL statement_timeout = '15min'", { transaction });
    await StoredFile.upsert({ path: 'app/VelixaLIMS.apk', contentType: 'application/vnd.android.package-archive', data }, { transaction });
  });
  console.log(`Published ${(data.length / 1048576).toFixed(1)} MB to the ${live ? 'LIVE' : 'LOCAL'} database - the login page link now serves it.`);
  await sequelize.close();
})().catch((e) => { console.error('Publish failed:', e.message); process.exit(1); });
