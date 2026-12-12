const router = require('express').Router();
const { authenticate } = require('../middleware/auth.middleware');
const { requireActiveSubscription } = require('../middleware/subscription.middleware');
const ctrl = require('../controllers/expense.controller');

// Access is checked inside each handler: the client must have Expenses
// switched on (Chief Admin) and the user's role must have the "expenses"
// screen (granted per role by Chief Admin).
router.use(authenticate, requireActiveSubscription);

router.get('/meta', ctrl.meta);
router.get('/report', ctrl.expenseReport);
router.get('/', ctrl.listExpenses);
router.post('/', ctrl.createExpense);
router.put('/:id/cancel', ctrl.cancelExpense);

module.exports = router;
