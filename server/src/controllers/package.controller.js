const XLSX = require('xlsx');
const { Op } = require('sequelize');
const { sequelize, Package, TestMaster } = require('../models');

// The client's next package code: "PKG" + the number after its highest
// PKG number (PKG001, PKG002 ...). Codes are per client.
async function nextPackageCode(clientId) {
  const existing = await Package.findAll({ where: { clientId }, attributes: ['packageCode'] });
  let maxN = 0;
  for (const p of existing) {
    const m = String(p.packageCode || '').match(/^PKG(\d+)$/i);
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  }
  const taken = new Set(existing.map((p) => String(p.packageCode).toUpperCase()));
  let n = maxN + 1;
  while (taken.has(`PKG${String(n).padStart(3, '0')}`)) n += 1;
  return `PKG${String(n).padStart(3, '0')}`;
}

// POST /api/masters/packages  { packageName, price, testIds: [1,2,3] }
// The package code is always generated (PKG001, PKG002 ... per client).
async function createPackage(req, res) {
  const { clientId } = req.user;
  const { packageName, price, testIds } = req.body;

  if (!String(packageName || '').trim() || price == null || price === '' || !Array.isArray(testIds) || testIds.length === 0) {
    return res.status(400).json({ message: 'Package name, price and at least one test are required' });
  }
  if (!Number.isFinite(Number(price)) || Number(price) < 0) {
    return res.status(400).json({ message: 'Enter a valid package price (0 or more)' });
  }
  const packageCode = await nextPackageCode(clientId);

  const tests = await TestMaster.findAll({ where: { id: testIds } });
  if (tests.length !== testIds.length) {
    return res.status(400).json({ message: 'One or more selected tests are invalid' });
  }

  const pkg = await Package.create({ clientId, packageCode, packageName, price });
  await pkg.setTestMasters(tests);

  return res.status(201).json(pkg);
}

// GET /api/masters/packages
async function listPackages(req, res) {
  const { clientId } = req.user;
  const packages = await Package.findAll({
    where: { clientId },
    include: [TestMaster],
    order: [['packageCode', 'ASC']],
  });
  return res.json(packages);
}

// PUT /api/masters/packages/:id  { packageName, price, testIds, active }
async function updatePackage(req, res) {
  const { clientId } = req.user;
  const pkg = await Package.findOne({ where: { id: req.params.id, clientId } });
  if (!pkg) return res.status(404).json({ message: 'Package not found' });

  const { packageName, price, testIds, active } = req.body;
  if (price !== undefined && (price === null || price === '' || !Number.isFinite(Number(price)) || Number(price) < 0)) {
    return res.status(400).json({ message: 'Enter a valid package price (0 or more)' });
  }
  if (packageName !== undefined && !String(packageName || '').trim()) {
    return res.status(400).json({ message: 'Package name cannot be empty' });
  }
  await pkg.update({
    packageName: packageName ?? pkg.packageName,
    price: price ?? pkg.price,
    active: active ?? pkg.active,
  });

  if (Array.isArray(testIds)) {
    if (testIds.length === 0) return res.status(400).json({ message: 'A package needs at least one test' });
    const tests = await TestMaster.findAll({ where: { id: testIds } });
    if (tests.length !== testIds.length) return res.status(400).json({ message: 'One or more selected tests are invalid' });
    await pkg.setTestMasters(tests);
  }

  return res.json(pkg);
}

// Tests in a package, as written in the sheet: test codes or exact test
// names, separated by commas (e.g. "TC0001, TC0005, Lipid Profile"). A name
// that itself has commas ("1, 25-Dihydroxy Vitamin D") is matched by joining
// neighbouring pieces - the longest match wins.
const MAX_NAME_PIECES = 5;
const normName = (s) => String(s || '').toLowerCase().replace(/\s*,\s*/g, ',').replace(/\s+/g, ' ').trim();
async function resolveIncludedTests(text) {
  const pieces = String(text || '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!pieces.length) return { tests: [], missing: [] };
  const candidates = new Set();
  for (let i = 0; i < pieces.length; i += 1) {
    for (let j = i + 1; j <= Math.min(pieces.length, i + MAX_NAME_PIECES); j += 1) candidates.add(normName(pieces.slice(i, j).join(',')));
  }
  const list = [...candidates];
  const found = await TestMaster.findAll({
    where: {
      [Op.or]: [
        sequelize.where(sequelize.fn('lower', sequelize.col('testCode')), { [Op.in]: list }),
        sequelize.where(
          sequelize.fn('lower', sequelize.fn('trim', sequelize.fn('regexp_replace', sequelize.fn('regexp_replace', sequelize.col('testName'), '\\s*,\\s*', ',', 'g'), '\\s+', ' ', 'g'))),
          { [Op.in]: list },
        ),
      ],
    },
    attributes: ['id', 'testCode', 'testName'],
  });
  const byCode = new Map(found.map((t) => [t.testCode.toLowerCase(), t]));
  const byName = new Map();
  for (const t of found) if (!byName.has(normName(t.testName))) byName.set(normName(t.testName), t);
  const tests = [];
  const missing = [];
  let i = 0;
  while (i < pieces.length) {
    let hit = null;
    let next = i + 1;
    for (let j = Math.min(pieces.length, i + MAX_NAME_PIECES); j > i; j -= 1) {
      const key = normName(pieces.slice(i, j).join(','));
      const t = (j === i + 1 && byCode.get(key)) || byName.get(key);
      if (t) { hit = t; next = j; break; }
    }
    if (!hit) missing.push(pieces[i]);
    else if (!tests.some((x) => x.id === hit.id)) tests.push(hit);
    i = next;
  }
  return { tests, missing };
}

// GET /api/masters/packages/template
// Columns: PACKAGE_CODE (blank = new package), PACKAGE_NAME, PRICE,
// INCLUDED_TESTS (test codes or names, comma-separated; blank = keep the
// package's tests). Lists the client's packages with their tests today.
async function downloadTemplate(req, res) {
  const { clientId } = req.user;
  const packages = await Package.findAll({ where: { clientId }, include: [TestMaster], order: [['packageCode', 'ASC']] });

  const rows = packages.length
    ? packages.map((p) => ({ PACKAGE_CODE: p.packageCode, PACKAGE_NAME: p.packageName, PRICE: p.price, INCLUDED_TESTS: (p.TestMasters || []).map((t) => t.testCode).join(', ') }))
    : [{ PACKAGE_CODE: '', PACKAGE_NAME: 'Example Package (new - leave PACKAGE_CODE blank)', PRICE: 999, INCLUDED_TESTS: 'TC0001, TC0002' }];

  const sheet = XLSX.utils.json_to_sheet(rows, { header: ['PACKAGE_CODE', 'PACKAGE_NAME', 'PRICE', 'INCLUDED_TESTS'] });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Packages');
  // The test codes the client can put in INCLUDED_TESTS.
  const tests = await TestMaster.findAll({ attributes: ['testCode', 'testName', 'category'], order: [['testName', 'ASC']] });
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(tests.map((t) => ({ TEST_CODE: t.testCode, TEST_NAME: t.testName, GROUP: t.category || '' }))), 'Test Codes');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="package-template.xlsx"');
  return res.send(buffer);
}

// POST /api/masters/packages/upload/preview  (multipart file)
async function previewUpload(req, res) {
  const { clientId } = req.user;
  if (!req.file) return res.status(400).json({ message: 'Excel/CSV file is required' });

  const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  const codes = [...new Set(rows.map((r) => String(r.PACKAGE_CODE || '').trim()).filter(Boolean))];
  const packages = await Package.findAll({ where: { clientId, packageCode: codes } });
  const packageByCode = new Map(packages.map((p) => [p.packageCode.toUpperCase(), p]));

  const preview = [];
  for (const [idx, r] of rows.entries()) {
    const packageCode = String(r.PACKAGE_CODE || '').trim();
    const packageName = String(r.PACKAGE_NAME || '').trim();
    const priceText = String(r.PRICE ?? '').trim();
    const price = Number(priceText);
    const isNew = !packageCode;
    const errors = [];
    if (!isNew && !packageByCode.has(packageCode.toUpperCase())) errors.push(`Unknown PACKAGE_CODE: ${packageCode} (leave it blank for a new package)`);
    if (priceText === '' || Number.isNaN(price) || price < 0) errors.push('PRICE is invalid');
    if (isNew && !packageName) errors.push('PACKAGE_NAME is required for a new package');
    const { tests, missing } = await resolveIncludedTests(r.INCLUDED_TESTS); // eslint-disable-line no-await-in-loop
    if (missing.length) errors.push(`Test not found: ${missing.join(', ')}`);
    if (isNew && tests.length === 0 && !missing.length) errors.push('INCLUDED_TESTS is required for a new package');
    if (!packageCode && !packageName && priceText === '' && !String(r.INCLUDED_TESTS || '').trim()) continue; // empty line
    preview.push({
      row: idx + 2,
      packageCode: isNew ? '' : packageByCode.get(packageCode.toUpperCase())?.packageCode || packageCode,
      packageName,
      price,
      isNew,
      testIds: tests.map((t) => t.id),
      tests: tests.map((t) => t.testCode).join(', '),
      valid: errors.length === 0,
      errors,
    });
  }

  return res.json({
    totalRows: preview.length,
    validRows: preview.filter((r) => r.valid).length,
    invalidRows: preview.filter((r) => !r.valid).length,
    preview,
  });
}

// POST /api/masters/packages/upload/commit
// { rows: [{ packageCode ('' = new), packageName, price, testIds }] }
async function commitUpload(req, res) {
  const { clientId } = req.user;
  const { rows } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ message: 'rows array is required' });
  }

  const results = { success: [], errors: [] };
  for (const row of rows) {
    const price = Number(row.price);
    const testIds = Array.isArray(row.testIds) ? [...new Set(row.testIds.map(Number).filter(Boolean))] : [];
    const tests = testIds.length ? await TestMaster.findAll({ where: { id: testIds } }) : []; // eslint-disable-line no-await-in-loop
    if (Number.isNaN(price) || price < 0 || tests.length !== testIds.length) {
      results.errors.push({ packageCode: row.packageCode, reason: 'Invalid price or tests' });
      continue;
    }
    if (!row.packageCode) {
      const name = String(row.packageName || '').trim();
      if (!name || !tests.length) { results.errors.push({ packageCode: name, reason: 'Name and tests are required for a new package' }); continue; }
      const pkg = await Package.create({ clientId, packageCode: await nextPackageCode(clientId), packageName: name, price }); // eslint-disable-line no-await-in-loop
      await pkg.setTestMasters(tests); // eslint-disable-line no-await-in-loop
      results.success.push({ packageCode: pkg.packageCode, price, created: true });
      continue;
    }
    const pkg = await Package.findOne({ where: { clientId, packageCode: row.packageCode } }); // eslint-disable-line no-await-in-loop
    if (!pkg) { results.errors.push({ packageCode: row.packageCode, reason: 'Unknown package code' }); continue; }
    const name = String(row.packageName || '').trim();
    await pkg.update({ price, ...(name && { packageName: name }) }); // eslint-disable-line no-await-in-loop
    if (tests.length) await pkg.setTestMasters(tests); // eslint-disable-line no-await-in-loop
    results.success.push({ packageCode: row.packageCode, price });
  }

  return res.json(results);
}

module.exports = { createPackage, listPackages, updatePackage, downloadTemplate, previewUpload, commitUpload };
