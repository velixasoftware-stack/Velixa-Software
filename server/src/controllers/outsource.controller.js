const { Op } = require('sequelize');
const {
  sequelize, Bill, BillItem, Client, OutsourceLab, Patient, Sample, Report,
} = require('../models');
const { saveUpload } = require('../utils/fileStore');
const { getCurrentActor } = require('../utils/auditContext');
const { locationWhere } = require('../utils/location');
const { buildOutsourcePdf, loadStoredFile, fileKind } = require('../utils/outsourcePdf');

// Outsourced reports: an order whose samples go to another lab skips
// collection and result entry here. The front desk picks the lab, uploads the
// report that lab sends back, and prints it on the chosen lab's letterhead.
// Chief Admin turns this on per client (Client.allowOutsourceReports).

const MAX_REPORT_BYTES = 10 * 1024 * 1024;

/** SENT -> REPORT_UPLOADED -> COMPLETED (printed); null when not sent out. */
function outsourceStatus(bill) {
  if (!bill.outsourceLabId) return null;
  if (bill.outsourcePrintedAt) return 'COMPLETED';
  if (bill.outsourceReportPath) return 'REPORT_UPLOADED';
  return 'SENT';
}

/** The client, or a 403 when Chief Admin hasn't turned this on for it. */
async function enabledClient(req, res) {
  const client = await Client.findByPk(req.user.clientId);
  if (!client?.allowOutsourceReports) {
    res.status(403).json({ message: 'Outsourced reports are not enabled for this lab - contact Velixa support' });
    return null;
  }
  return client;
}

const labJson = (l) => ({
  id: l.id, name: l.name, letterheadUrl: l.letterheadPath || null,
  topMarginMm: l.topMarginMm, bottomMarginMm: l.bottomMarginMm, active: l.active,
});

/** Letterhead top/bottom space in mm: undefined = unchanged, '' = default, else 0-120. */
function parseMargin(raw) {
  if (raw === undefined) return { skip: true };
  if (raw === '' || raw === null) return { value: null };
  const mm = Number(raw);
  if (!Number.isInteger(mm) || mm < 0 || mm > 120) return { error: 'Letterhead top/bottom space must be a whole number of mm between 0 and 120' };
  return { value: mm };
}

function checkLetterheadFile(file) {
  if (!file) return null;
  const kind = fileKind(file.buffer);
  return kind === 'png' || kind === 'jpg' ? null : 'The letterhead must be a PNG or JPG image';
}

// GET /api/branding/outsource-labs (MANAGER) - every lab, inactive too.
async function listLabs(req, res) {
  if (!(await enabledClient(req, res))) return;
  const labs = await OutsourceLab.findAll({ where: { clientId: req.user.clientId }, order: [['name', 'ASC']] });
  return res.json(labs.map(labJson));
}

// GET /api/billing/outsource-labs - the active ones, for the Orders picker.
async function listActiveLabs(req, res) {
  if (!(await enabledClient(req, res))) return;
  const labs = await OutsourceLab.findAll({ where: { clientId: req.user.clientId, active: true }, order: [['name', 'ASC']] });
  return res.json(labs.map(labJson));
}

// POST /api/branding/outsource-labs  multipart: name, letterhead?, topMarginMm?, bottomMarginMm?
async function createLab(req, res) {
  const client = await enabledClient(req, res);
  if (!client) return;
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Lab name is required' });
  const exists = await OutsourceLab.findOne({ where: { clientId: client.id, name: { [Op.iLike]: name } } });
  if (exists) return res.status(400).json({ message: `A lab named "${name}" already exists` });
  const fileError = checkLetterheadFile(req.file);
  if (fileError) return res.status(400).json({ message: fileError });
  const top = parseMargin(req.body.topMarginMm);
  const bottom = parseMargin(req.body.bottomMarginMm);
  if (top.error || bottom.error) return res.status(400).json({ message: top.error || bottom.error });

  const lab = await OutsourceLab.create({
    clientId: client.id, name, topMarginMm: top.value ?? null, bottomMarginMm: bottom.value ?? null,
  });
  if (req.file) await lab.update({ letterheadPath: await saveUpload(client.id, `outsource-lab-${lab.id}-letterhead`, req.file) });
  return res.status(201).json(labJson(lab));
}

// PUT /api/branding/outsource-labs/:id  multipart: name?, letterhead?, topMarginMm?, bottomMarginMm?, active?
async function updateLab(req, res) {
  const client = await enabledClient(req, res);
  if (!client) return;
  const lab = await OutsourceLab.findOne({ where: { id: req.params.id, clientId: client.id } });
  if (!lab) return res.status(404).json({ message: 'Lab not found' });

  const updates = {};
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name) return res.status(400).json({ message: 'Lab name is required' });
    const exists = await OutsourceLab.findOne({ where: { clientId: client.id, name: { [Op.iLike]: name }, id: { [Op.ne]: lab.id } } });
    if (exists) return res.status(400).json({ message: `A lab named "${name}" already exists` });
    updates.name = name;
  }
  if (req.body.active !== undefined) updates.active = req.body.active === true || req.body.active === 'true';
  for (const field of ['topMarginMm', 'bottomMarginMm']) {
    const m = parseMargin(req.body[field]);
    if (m.error) return res.status(400).json({ message: m.error });
    if (!m.skip) updates[field] = m.value;
  }
  const fileError = checkLetterheadFile(req.file);
  if (fileError) return res.status(400).json({ message: fileError });
  if (req.file) updates.letterheadPath = await saveUpload(client.id, `outsource-lab-${lab.id}-letterhead`, req.file);

  await lab.update(updates);
  return res.json(labJson(lab));
}

/** This client's bill, within the user's location. */
function findBill(req) {
  return Bill.findOne({ where: { id: req.params.billId, clientId: req.user.clientId, ...locationWhere(req) } });
}

// PUT /api/billing/bills/:billId/outsource  { outsourceLabId } - null/'' takes it back in-house.
async function setBillLab(req, res) {
  if (!(await enabledClient(req, res))) return;
  const bill = await findBill(req);
  if (!bill) return res.status(404).json({ message: 'Order not found' });

  const raw = req.body.outsourceLabId;
  if (raw === null || raw === '' || raw === undefined) {
    if (bill.outsourceReportPath) return res.status(400).json({ message: 'A report is already uploaded for this order - it stays with its lab' });
    await bill.update({ outsourceLabId: null });
    return res.json({ status: null });
  }
  const lab = await OutsourceLab.findOne({ where: { id: Number(raw), clientId: req.user.clientId, active: true } });
  if (!lab) return res.status(400).json({ message: 'Choose one of your active outside labs' });
  await bill.update({ outsourceLabId: lab.id });
  return res.json({ status: outsourceStatus(bill), labName: lab.name });
}

// POST /api/billing/bills/:billId/outsource/report  multipart: report (PDF/PNG/JPG, up to 10 MB)
// Saves the outside lab's report and releases the order's tests, so the order
// shows in Completed and needs no collection or result entry here.
async function uploadReport(req, res) {
  if (!(await enabledClient(req, res))) return;
  const bill = await findBill(req);
  if (!bill) return res.status(404).json({ message: 'Order not found' });
  if (!bill.outsourceLabId) return res.status(400).json({ message: 'Choose the lab the samples were sent to first' });
  if (!req.file) return res.status(400).json({ message: 'Choose the report file to upload' });
  if (!fileKind(req.file.buffer)) return res.status(400).json({ message: 'The report must be a PDF, PNG or JPG file' });
  if (req.file.size > MAX_REPORT_BYTES) return res.status(400).json({ message: 'The report file must be 10 MB or smaller' });

  const actor = getCurrentActor();
  const path = await saveUpload(req.user.clientId, `outsource-report-${bill.id}`, req.file);
  await sequelize.transaction(async (t) => {
    const samples = await Sample.findAll({
      where: { clientId: req.user.clientId, status: { [Op.notIn]: ['RELEASED', 'CANCELLED'] } },
      include: [{ model: BillItem, where: { billId: bill.id }, attributes: [] }, Report],
      transaction: t,
    });
    const now = new Date();
    for (const s of samples) {
      await s.update({ status: 'RELEASED' }, { transaction: t });
      if (s.Report) {
        await s.Report.update({
          status: 'RELEASED', releasedAt: now, releasedByUserId: req.user.id, releasedBy: actor,
        }, { transaction: t });
      }
    }
    // A new upload must be printed again before the order counts as completed.
    await bill.update({
      outsourceReportPath: path, outsourceUploadedAt: now, outsourceUploadedBy: actor,
      outsourcePrintedAt: null, outsourcePrintedBy: null,
    }, { transaction: t });
  });
  return res.json({ status: outsourceStatus(bill), uploadedAt: bill.outsourceUploadedAt });
}

/** What the report screen shows for an outsourced order. */
async function outsourceInfo(bill) {
  const [lab, patient] = await Promise.all([
    bill.outsourceLabId ? OutsourceLab.findByPk(bill.outsourceLabId) : null,
    Patient.findByPk(bill.patientId, { attributes: ['title', 'name', 'umr', 'age', 'ageUnit', 'gender'] }),
  ]);
  return {
    billId: bill.id, billNo: bill.billNo, labName: lab?.name || null, status: outsourceStatus(bill),
    uploadedAt: bill.outsourceUploadedAt, uploadedBy: bill.outsourceUploadedBy,
    printedAt: bill.outsourcePrintedAt, printedBy: bill.outsourcePrintedBy,
    patient: patient ? patient.toJSON() : null,
  };
}

// POST /api/report-view/bills/:billId/outsource/print - the report on the
// lab's letterhead as a PDF; the first print marks the order COMPLETED.
async function printReport(req, res) {
  const client = await enabledClient(req, res);
  if (!client) return;
  const bill = await findBill(req);
  if (!bill) return res.status(404).json({ message: 'Order not found' });
  if (!bill.outsourceReportPath) return res.status(400).json({ message: 'No report has been uploaded for this order yet' });

  const lab = bill.outsourceLabId ? await OutsourceLab.findByPk(bill.outsourceLabId) : null;
  // The lab's own letterhead and space; without one, the client's own letterhead
  // at full page (the client's margins are for its in-house reports).
  const useLab = !!lab?.letterheadPath;
  const [report, letterhead] = await Promise.all([
    loadStoredFile(bill.outsourceReportPath),
    loadStoredFile(useLab ? lab.letterheadPath : client.reportLetterheadPath),
  ]);
  if (!report) return res.status(404).json({ message: 'The uploaded report file could not be found - upload it again' });

  let pdf;
  try {
    pdf = await buildOutsourcePdf({
      report,
      letterhead,
      topMm: useLab ? lab.topMarginMm : null,
      bottomMm: useLab ? lab.bottomMarginMm : null,
      title: `Lab Report ${bill.billNo}`,
    });
  } catch (err) {
    return res.status(400).json({ message: `The uploaded report could not be read (${err.message}) - upload it again as a PDF or image` });
  }
  if (!bill.outsourcePrintedAt) await bill.update({ outsourcePrintedAt: new Date(), outsourcePrintedBy: getCurrentActor() });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="report-${bill.billNo}.pdf"`);
  return res.send(pdf);
}

module.exports = {
  outsourceStatus, outsourceInfo, listLabs, listActiveLabs, createLab, updateLab, setBillLab, uploadReport, printReport,
};
