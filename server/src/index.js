require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
require('express-async-errors'); // makes thrown/rejected errors in async route handlers reach the error middleware instead of crashing the process
const cors = require('cors');
const helmet = require('helmet');
const { sequelize, Role } = require('./models');
const { ALL_CHIEF_ADMIN_ROLES } = require('./utils/roles');
const routes = require('./routes');
const { expireOverdueSubscriptions } = require('./controllers/subscription.controller');
const { backfillSystemUsers } = require('./controllers/client.controller');
const { seedDefaultPatientTitles } = require('./controllers/patientTitle.controller');
const { ensureFirstChiefAdmin } = require('./controllers/chiefAdminUser.controller');
const { dropStaleDiskCopy, serveStoredFile, backfillStoredFiles } = require('./utils/fileStore');

const app = express();
const UPLOAD_ROOT = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

app.use(helmet({
  // Disabled: the default CSP would block the Razorpay checkout script and
  // other external resources this app loads; a tuned CSP can be added later
  // if needed.
  contentSecurityPolicy: false,
  // Disabled: the client (Netlify) and this API are served from different
  // origins, and the client needs to load /uploads images (logos,
  // letterheads, signatures) cross-origin - the default policy would block that.
  crossOriginResourcePolicy: false,
}));
// The site (lims.thevelixa.in on Netlify) calls this API directly - maxAge lets
// the browser reuse its CORS check for 2 hours instead of asking before most requests.
app.use(cors({ origin: process.env.CLIENT_URL || '*', maxAge: 7200 }));
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf.toString(); },
}));
app.use('/uploads', dropStaleDiskCopy, express.static(UPLOAD_ROOT), serveStoredFile); // disk cache first, then the database copy

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api', routes);

// In production the built React app (app/client/dist) is served by this same
// process, so the whole thing is reachable at one URL - no separate static
// host or CORS setup needed. Any path that isn't /api or /uploads falls
// through to index.html so React Router can handle client-side routes.
const CLIENT_DIST = path.join(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(CLIENT_DIST)) {
  // Vite's /assets files carry a content hash in their name, so a browser can
  // keep them for a year - a new build gets new names. index.html must always
  // be re-checked so a deploy is picked up; the logos/icons can sit a day.
  app.use(express.static(CLIENT_DIST, {
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  }));
  app.get(/^(?!\/api|\/uploads).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ message: err.message || 'Internal server error' });
});

const PORT = process.env.PORT || 4000;

async function start() {
  await sequelize.authenticate();
  await sequelize.sync(); // dev convenience; use real migrations in production
  // sync() above never alters an already-existing table, so a column added to a model after the
  // table was first created has to be added out-of-band here — idempotent, safe to run every boot.
  // Sent as one batched query (one round trip) instead of one query per
  // column - each round trip to a far-away database adds to every cold start.
  await sequelize.query([
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS method VARCHAR(255)',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS payments JSONB', // split payment at billing
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS sequence INTEGER',
    'ALTER TABLE client_role_screen ADD COLUMN IF NOT EXISTS "grantedScreens" JSON NOT NULL DEFAULT \'[]\'',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client_test_price ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE bill_item ADD COLUMN IF NOT EXISTS "packageId" INTEGER REFERENCES package(id) ON DELETE SET NULL',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS remarks TEXT',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "remarksBig" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE patient ADD COLUMN IF NOT EXISTS "ageUnit" VARCHAR(255) DEFAULT \'Years\'',
    'ALTER TABLE parameter_normal_range ADD COLUMN IF NOT EXISTS "ageUnit" VARCHAR(255) DEFAULT \'Years\'',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "visitType" VARCHAR(255) DEFAULT \'WALK-IN\'',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "priority" VARCHAR(255) DEFAULT \'ROUTINE\'',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS department VARCHAR(255)',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS designation VARCHAR(255)',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS "signaturePath" VARCHAR(255)',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "dueAmount" DECIMAL(10,2) NOT NULL DEFAULT 0',
    'ALTER TABLE bill_discount ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMPTZ',
    'ALTER TABLE bill_discount ADD COLUMN IF NOT EXISTS "fromDueAmount" DECIMAL(10,2) NOT NULL DEFAULT 0',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS "isSystemUser" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "qrPaymentRequired" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS description TEXT',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMPTZ',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "revokedReason" VARCHAR(255)',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "gstPercent" DECIMAL(5,2) NOT NULL DEFAULT 0',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "cgstAmount" DECIMAL(10,2) NOT NULL DEFAULT 0',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "sgstAmount" DECIMAL(10,2) NOT NULL DEFAULT 0',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "taxAmount" DECIMAL(10,2) NOT NULL DEFAULT 0',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "defaultGstPercent" DECIMAL(5,2) NOT NULL DEFAULT 0',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "brandingName" VARCHAR(255)',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "brandingAddress" VARCHAR(255)',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "brandingMobile" VARCHAR(255)',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "brandingEmail" VARCHAR(255)',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "releasedByUserId" INTEGER',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS "signatureName" VARCHAR(255)',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "collectedBy" VARCHAR(255)',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "resultEnteredAt" TIMESTAMPTZ',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "resultEnteredBy" VARCHAR(255)',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "verifiedBy" VARCHAR(255)',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "releasedBy" VARCHAR(255)',
    'ALTER TABLE report ADD COLUMN IF NOT EXISTS "revokedBy" VARCHAR(255)',
    'ALTER TABLE test_master ADD COLUMN IF NOT EXISTS "testType" VARCHAR(255) NOT NULL DEFAULT \'REGULAR\'',
    'ALTER TABLE client_test_price ADD COLUMN IF NOT EXISTS "overrideChiefInactive" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "normalRangeText" TEXT',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "normalRangeTextMale" TEXT',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "normalRangeTextFemale" TEXT',
    // A clinic's private copy of a universal parameter's ranges (null = shared rows).
    'ALTER TABLE parameter_normal_range ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES client(id) ON DELETE CASCADE',
    // One payor period may now have several invoices - drop the old unique
    // (payorId, month) index and keep a plain one for lookups.
    'DROP INDEX IF EXISTS payor_invoice_payor_id_month',
    'CREATE INDEX IF NOT EXISTS payor_invoice_payor_id_month_idx ON payor_invoice ("payorId", month)',
    'ALTER TABLE patient ADD COLUMN IF NOT EXISTS title VARCHAR(255)',
    'ALTER TABLE patient_title ADD COLUMN IF NOT EXISTS gender VARCHAR(255)',
    'ALTER TABLE parameter_normal_range ADD COLUMN IF NOT EXISTS "rangeText" TEXT',
    'ALTER TABLE parameter_normal_range ADD COLUMN IF NOT EXISTS "ageMaxUnit" VARCHAR(255)',
    // A range row for everyone was called "Any"; it's "All" now.
    'UPDATE parameter_normal_range SET gender = \'All\' WHERE gender = \'Any\'',
    'ALTER TABLE parameter_normal_range ALTER COLUMN gender SET DEFAULT \'All\'',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "reportToken" VARCHAR(64)',
    'CREATE UNIQUE INDEX IF NOT EXISTS bill_report_token_idx ON bill ("reportToken")',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "reportTopMarginMm" INTEGER',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "reportBottomMarginMm" INTEGER',
    // Client locations: which one a user works at, and where each bill/sample was made.
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS "allLocations" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client_user ADD COLUMN IF NOT EXISTS "locationId" INTEGER REFERENCES client_location(id) ON DELETE SET NULL',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "locationId" INTEGER REFERENCES client_location(id) ON DELETE SET NULL',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "locationId" INTEGER REFERENCES client_location(id) ON DELETE SET NULL',
    // Bills from before a client had locations belong to its Main location.
    'UPDATE bill b SET "locationId" = l.id FROM client_location l WHERE l."clientId" = b."clientId" AND l."isMain" AND b."locationId" IS NULL',
    'UPDATE sample s SET "locationId" = l.id FROM client_location l WHERE l."clientId" = s."clientId" AND l."isMain" AND s."locationId" IS NULL',
    // Indexes on the columns every lab/billing/report lookup filters or joins
    // by - Postgres doesn't create them for foreign keys, so without them each
    // lookup reads the whole table, which gets slower as bills and results grow.
    'CREATE INDEX IF NOT EXISTS result_sample_id ON result ("sampleId")',
    'CREATE INDEX IF NOT EXISTS sample_client_id ON sample ("clientId")',
    'CREATE INDEX IF NOT EXISTS sample_bill_item_id ON sample ("billItemId")',
    'CREATE INDEX IF NOT EXISTS bill_item_bill_id ON bill_item ("billId")',
    'CREATE INDEX IF NOT EXISTS bill_client_created ON bill ("clientId", "createdAt")',
    'CREATE INDEX IF NOT EXISTS report_sample_id ON report ("sampleId")',
    'CREATE INDEX IF NOT EXISTS parameter_master_test_id ON parameter_master ("testId")',
    'CREATE INDEX IF NOT EXISTS parameter_normal_range_parameter_id ON parameter_normal_range ("parameterId")',
    'CREATE INDEX IF NOT EXISTS patient_client_id ON patient ("clientId")',
    // Barcode Received step (per client) - see Client.requireBarcodeReceive.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "requireBarcodeReceive" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "receivedAt" TIMESTAMPTZ',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "receivedBy" VARCHAR(255)',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "barcodePrefix" VARCHAR(3)',
    'CREATE UNIQUE INDEX IF NOT EXISTS client_barcode_prefix ON client ("barcodePrefix")',
    // Outsourced reports - see Client.allowOutsourceReports / OutsourceLab.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "allowOutsourceReports" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourceLabId" INTEGER REFERENCES outsource_lab(id) ON DELETE SET NULL',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourceReportPath" VARCHAR(255)',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourceUploadedAt" TIMESTAMPTZ',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourceUploadedBy" VARCHAR(255)',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourcePrintedAt" TIMESTAMPTZ',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourcePrintedBy" VARCHAR(255)',
    // Test-wise send-out - see BillItem.outsourceLabId / OutsourceReport.
    'ALTER TABLE bill_item ADD COLUMN IF NOT EXISTS "outsourceLabId" INTEGER REFERENCES outsource_lab(id) ON DELETE SET NULL',
    'ALTER TABLE bill_item ADD COLUMN IF NOT EXISTS "outsourceReportId" INTEGER REFERENCES outsource_report(id) ON DELETE SET NULL',
    'ALTER TABLE bill_item ADD COLUMN IF NOT EXISTS "outsourceSentAt" TIMESTAMPTZ',
    'ALTER TABLE bill_item ADD COLUMN IF NOT EXISTS "outsourceSentBy" VARCHAR(255)',
    'ALTER TABLE outsource_report ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ',
    'ALTER TABLE outsource_report ADD COLUMN IF NOT EXISTS "deletedBy" VARCHAR(255)',
    'ALTER TABLE outsource_report ADD COLUMN IF NOT EXISTS "deletedTests" TEXT',
    'ALTER TABLE bill ADD COLUMN IF NOT EXISTS "outsourceMigrated" BOOLEAN NOT NULL DEFAULT false',
    // Orders sent out as a whole, before test-wise send-out: copied to their
    // tests once per order (outsourceMigrated), so later changes stay.
    `INSERT INTO outsource_report ("clientId", "billId", "outsourceLabId", path, "uploadedAt", "uploadedBy", "printedAt", "printedBy", "createdAt", "updatedAt")
      SELECT "clientId", id, "outsourceLabId", "outsourceReportPath", "outsourceUploadedAt", "outsourceUploadedBy", "outsourcePrintedAt", "outsourcePrintedBy", now(), now()
      FROM bill WHERE "outsourceReportPath" IS NOT NULL AND NOT "outsourceMigrated"`,
    `UPDATE bill_item i SET "outsourceLabId" = b."outsourceLabId",
      "outsourceReportId" = (SELECT max(r.id) FROM outsource_report r WHERE r."billId" = b.id)
      FROM bill b WHERE b.id = i."billId" AND i.status = 'ACTIVE' AND NOT b."outsourceMigrated"
      AND (b."outsourceLabId" IS NOT NULL OR b."outsourceReportPath" IS NOT NULL)`,
    `UPDATE bill SET "outsourceMigrated" = true WHERE NOT "outsourceMigrated"
      AND ("outsourceLabId" IS NOT NULL OR "outsourceReportPath" IS NOT NULL)`,
    // Expenses - see Client.allowExpenses / Expense.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "allowExpenses" BOOLEAN NOT NULL DEFAULT false',
    // Bill Receipt print format - see Client.billPrintFormat.
    "ALTER TABLE client ADD COLUMN IF NOT EXISTS \"billPrintFormat\" VARCHAR(16) NOT NULL DEFAULT 'A4'",
    // Auto thermal print after Generate Bill - see Client.autoPrintThermal.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "autoPrintThermal" BOOLEAN NOT NULL DEFAULT TRUE',
    // QR code on patient reports - see Client.reportQrEnabled.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "reportQrEnabled" BOOLEAN NOT NULL DEFAULT false',
    // Lab automation settings + result entry helpers - see Client / ParameterMaster.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "autoCollectSample" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "diffCountCheck" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "autoCalculate" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "defaultResults" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "defaultResult" TEXT',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "formula" TEXT',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "formulaDecimals" INTEGER',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "isDifferential" BOOLEAN NOT NULL DEFAULT false',
    // More lab automation switches + critical limits - see Client / ParameterMaster.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "autoBarcode" BOOLEAN NOT NULL DEFAULT true',
    // Demo / training mode - see Client.demoMode / Sample.demoData.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "demoMode" BOOLEAN NOT NULL DEFAULT false',
    // Report patient / order details fields per client - see Client.reportHeaderFields.
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "reportHeaderFields" TEXT',
    'ALTER TABLE sample ADD COLUMN IF NOT EXISTS "demoData" BOOLEAN NOT NULL DEFAULT false',
    // Auto Result Entry master option. Added once: clients that already used
    // auto calculation / differential check / default results keep them on.
    `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'client' AND column_name = 'autoResultEntry') THEN
        ALTER TABLE client ADD COLUMN "autoResultEntry" BOOLEAN NOT NULL DEFAULT false;
        UPDATE client SET "autoResultEntry" = true WHERE "diffCountCheck" OR "autoCalculate" OR "defaultResults";
      END IF;
    END $$`,
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "showRefRange" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "abnormalFlags" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "prevResultCompare" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "historyDays" INTEGER NOT NULL DEFAULT 400',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "sameResultWarning" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "ageBasedRanges" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "genderBasedRanges" BOOLEAN NOT NULL DEFAULT true',
    'ALTER TABLE client ADD COLUMN IF NOT EXISTS "requireVerification" BOOLEAN NOT NULL DEFAULT false',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "criticalLow" VARCHAR(255)',
    'ALTER TABLE parameter_master ADD COLUMN IF NOT EXISTS "criticalHigh" VARCHAR(255)',
  ].join(';\n'));
  // The new RECEIVED sample status - its own statement, as Postgres adds an enum
  // value outside a multi-statement batch. IF NOT EXISTS: safe on every boot.
  await sequelize.query('ALTER TYPE "enum_sample_status" ADD VALUE IF NOT EXISTS \'RECEIVED\' AFTER \'COLLECTED\'');
  // Every Chief Admin role (e.g. MARKETING_LEAD, added later) must exist as a Role row to be assignable.
  for (const name of ALL_CHIEF_ADMIN_ROLES) await Role.findOrCreate({ where: { name } }); // eslint-disable-line no-await-in-loop
  await ensureFirstChiefAdmin();
  await seedDefaultPatientTitles();
  await backfillStoredFiles();
  await sequelize.query("ALTER TYPE enum_report_status ADD VALUE IF NOT EXISTS 'REVOKED'");
  await backfillSystemUsers();
  await expireOverdueSubscriptions();
  setInterval(() => {
    expireOverdueSubscriptions().catch((err) => console.error('expireOverdueSubscriptions failed:', err));
  }, 24 * 60 * 60 * 1000);

  app.listen(PORT, () => console.log(`HMS/LIMS API listening on port ${PORT}`));
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
