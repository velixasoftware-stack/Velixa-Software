const { Op } = require('sequelize');
const XLSX = require('xlsx');
const { Client, ClientUser, ClientLocation, Expense } = require('../models');
const { getCurrentActor } = require('../utils/auditContext');
const { locationWhere, sessionLocationId } = require('../utils/location');
const { screensForUser } = require('./roleScreen.controller');

// Suggested heads; anything else typed is kept as its own category.
const DEFAULT_CATEGORIES = [
  'Salary', 'Rent', 'Electricity', 'Water', 'Internet / Phone', 'Courier / Transport', 'Lab Consumables',
  'Reagents', 'Stationery / Printing', 'Tea / Snacks', 'Maintenance / Repairs', 'Cleaning', 'Fuel', 'Marketing', 'Miscellaneous',
];
const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Cheque'];

const IST_OFFSET_MS = 330 * 60 * 1000;
const todayIST = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Expenses are open to a client user only when Chief Admin has switched
 * them on for the client AND the user's role has the "expenses" screen
 * (granted per role by Chief Admin; the client's ADMIN always has it).
 */
async function expenseAccess(req) {
  const { clientId, roles = [] } = req.user;
  const client = await Client.findByPk(clientId, { attributes: ['id', 'allowExpenses'] });
  if (!client?.allowExpenses) return { ok: false, message: 'Expenses are not enabled for this clinic. Contact your administrator.' };
  const screens = await screensForUser(clientId, roles);
  if (!screens.includes('expenses')) return { ok: false, message: 'You do not have access to Expenses.' };
  return { ok: true };
}

async function guard(req, res) {
  const access = await expenseAccess(req);
  if (!access.ok) { res.status(403).json({ message: access.message }); return false; }
  return true;
}

/** Location the list/report covers: Manager/Admin all or the picked one; others their own. */
function expenseLocationWhere(req) {
  const roles = req.user.roles || [];
  if (roles.includes('MANAGER') || roles.includes('ADMIN')) {
    const picked = Number.parseInt(req.query.locationId, 10);
    return Number.isInteger(picked) && picked > 0 ? { locationId: picked } : {};
  }
  return locationWhere(req);
}

function periodWhere(from, to) {
  const range = {};
  if (isDay(from)) range[Op.gte] = from;
  if (isDay(to)) range[Op.lte] = to;
  return Object.getOwnPropertySymbols(range).length ? { expenseDate: range } : {};
}

/** "frontoffice (DEMO001)" -> "frontoffice" */
const actorName = (actor) => String(actor || '').replace(/\s*\([^)]*\)\s*$/, '');

// GET /api/expenses/meta - is it on for me, the users an amount can be taken
// from, the categories and payment modes to pick from.
async function meta(req, res) {
  const access = await expenseAccess(req);
  if (!access.ok) return res.json({ enabled: false, message: access.message });
  const { clientId } = req.user;
  const [users, used] = await Promise.all([
    ClientUser.findAll({
      where: { clientId, active: true, isSystemUser: { [Op.not]: true } },
      attributes: ['id', 'username', 'name'],
      order: [['username', 'ASC']],
    }),
    Expense.findAll({ where: { clientId }, attributes: ['category'], group: ['category'], raw: true }),
  ]);
  const me = actorName(getCurrentActor());
  const categories = [...new Set([...DEFAULT_CATEGORIES, ...used.map((u) => u.category).filter(Boolean)])];
  return res.json({
    enabled: true,
    users: users.map((u) => ({ id: u.id, username: u.username, name: u.name || u.username })),
    me,
    categories,
    paymentModes: PAYMENT_MODES,
    today: todayIST(),
  });
}

function expenseRow(e) {
  return {
    id: e.id,
    expenseDate: e.expenseDate,
    category: e.category,
    amount: Number(e.amount),
    paymentMode: e.paymentMode,
    paidTo: e.paidTo,
    description: e.description,
    takenFromUser: e.takenFromUser,
    takenFromName: e.TakenFrom?.name || e.takenFromUser,
    location: e.ClientLocation?.name || null,
    createdBy: actorName(e.createdBy),
    createdAt: e.createdAt,
    cancelledAt: e.cancelledAt,
    cancelledBy: e.cancelledBy ? actorName(e.cancelledBy) : null,
    cancelReason: e.cancelReason,
  };
}

async function findExpenses(req) {
  const { clientId } = req.user;
  const { from, to } = req.query;
  return Expense.findAll({
    where: { clientId, ...periodWhere(from, to), ...expenseLocationWhere(req) },
    include: [{ model: ClientUser, as: 'TakenFrom', attributes: ['username', 'name'] }, { model: ClientLocation, attributes: ['name'] }],
    order: [['expenseDate', 'DESC'], ['id', 'DESC']],
  });
}

// GET /api/expenses?from=&to=&locationId=
async function listExpenses(req, res) {
  if (!(await guard(req, res))) return undefined;
  return res.json((await findExpenses(req)).map(expenseRow));
}

// POST /api/expenses { expenseDate, category, amount, paymentMode, paidTo, description, takenFromUserId }
async function createExpense(req, res) {
  if (!(await guard(req, res))) return undefined;
  const { clientId } = req.user;
  const { expenseDate, category, amount, paymentMode, paidTo, description, takenFromUserId } = req.body;

  const date = isDay(expenseDate) ? expenseDate : todayIST();
  if (date > todayIST()) return res.status(400).json({ message: 'Expense date cannot be in the future' });
  const cat = String(category || '').trim();
  if (!cat) return res.status(400).json({ message: 'Category is required' });
  const amt = round2(Number(amount));
  if (!(amt > 0)) return res.status(400).json({ message: 'Amount must be more than 0' });
  if (amt > 10000000) return res.status(400).json({ message: 'Amount is too large' });
  const mode = String(paymentMode || 'Cash').trim() || 'Cash';
  const user = await ClientUser.findOne({ where: { id: Number(takenFromUserId) || 0, clientId } });
  if (!user) return res.status(400).json({ message: 'Choose the user the amount was taken from' });

  const expense = await Expense.create({
    clientId,
    locationId: await sessionLocationId(req),
    expenseDate: date,
    category: cat.slice(0, 100),
    amount: amt,
    paymentMode: mode.slice(0, 50),
    paidTo: String(paidTo || '').trim().slice(0, 150) || null,
    description: String(description || '').trim().slice(0, 500) || null,
    takenFromUserId: user.id,
    takenFromUser: user.username,
  });
  return res.status(201).json({ id: expense.id });
}

// PUT /api/expenses/:id/cancel { reason }
async function cancelExpense(req, res) {
  if (!(await guard(req, res))) return undefined;
  const { clientId } = req.user;
  const expense = await Expense.findOne({ where: { id: req.params.id, clientId, ...locationWhere(req) } });
  if (!expense) return res.status(404).json({ message: 'Expense not found' });
  if (expense.cancelledAt) return res.status(400).json({ message: 'This expense is already cancelled' });
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ message: 'A reason is required to cancel an expense' });
  await expense.update({ cancelledAt: new Date(), cancelledBy: getCurrentActor(), cancelReason: reason.slice(0, 255) });
  return res.json({ ok: true });
}

/** Totals of the active (not cancelled) expenses: per day/month, category, user and mode. */
function summarise(expenses, groupBy) {
  const active = expenses.filter((e) => !e.cancelledAt);
  const bucket = () => new Map();
  const add = (map, key, extra, amount) => {
    if (!map.has(key)) map.set(key, { ...extra, count: 0, amount: 0 });
    const r = map.get(key); r.count += 1; r.amount = round2(r.amount + amount);
  };
  const periods = bucket(); const categories = bucket(); const users = bucket(); const modes = bucket();
  for (const e of active) {
    const amount = Number(e.amount);
    const period = groupBy === 'month' ? String(e.expenseDate).slice(0, 7) : String(e.expenseDate);
    add(periods, period, { period }, amount);
    add(categories, e.category, { category: e.category }, amount);
    add(users, e.takenFromUser, { user: e.takenFromUser, name: e.TakenFrom?.name || e.takenFromUser }, amount);
    add(modes, e.paymentMode, { mode: e.paymentMode }, amount);
  }
  const byAmount = (a, b) => b.amount - a.amount;
  return {
    total: round2(active.reduce((s, e) => s + Number(e.amount), 0)),
    count: active.length,
    cancelledCount: expenses.length - active.length,
    byPeriod: [...periods.values()].sort((a, b) => a.period.localeCompare(b.period)),
    byCategory: [...categories.values()].sort(byAmount),
    byUser: [...users.values()].sort(byAmount),
    byMode: [...modes.values()].sort(byAmount),
  };
}

// GET /api/expenses/report?from=&to=&groupBy=day|month&locationId=[&format=xlsx]
async function expenseReport(req, res) {
  if (!(await guard(req, res))) return undefined;
  const groupBy = req.query.groupBy === 'month' ? 'month' : 'day';
  const expenses = await findExpenses(req);
  const summary = summarise(expenses, groupBy);
  if (req.query.format !== 'xlsx') return res.json(summary);

  const rows = expenses.map(expenseRow).map((e) => ({
    Date: e.expenseDate, Category: e.category, Amount: e.amount, 'Payment Mode': e.paymentMode,
    'Taken From (User)': e.takenFromName === e.takenFromUser ? e.takenFromUser : `${e.takenFromName} (${e.takenFromUser})`,
    'Paid To': e.paidTo || '', Description: e.description || '', Location: e.location || '',
    'Entered By': e.createdBy, Status: e.cancelledAt ? `Cancelled - ${e.cancelReason || ''}` : 'Active',
  }));
  const none = (label) => [{ [label]: 'No expenses in this period' }];
  const wb = XLSX.utils.book_new();
  const periodLabel = groupBy === 'month' ? 'Month' : 'Date';
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary.byPeriod.length
    ? [...summary.byPeriod.map((p) => ({ [periodLabel]: p.period, Entries: p.count, Amount: p.amount })), { [periodLabel]: 'TOTAL', Entries: summary.count, Amount: summary.total }]
    : none(periodLabel)), groupBy === 'month' ? 'Month-wise' : 'Day-wise');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary.byCategory.length
    ? summary.byCategory.map((c) => ({ Category: c.category, Entries: c.count, Amount: c.amount })) : none('Category')), 'Category-wise');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary.byUser.length
    ? summary.byUser.map((u) => ({ User: u.user, Name: u.name, Entries: u.count, Amount: u.amount })) : none('User')), 'User-wise');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : none('Date')), 'All Expenses');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="expenses.xlsx"');
  return res.send(buffer);
}

module.exports = {
  meta, listExpenses, createExpense, cancelExpense, expenseReport, DEFAULT_CATEGORIES,
};
