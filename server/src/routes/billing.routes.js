const router = require('express').Router();
const multer = require('multer');
const { authenticate } = require('../middleware/auth.middleware');
const { requireRole } = require('../middleware/role.middleware');
const { requireActiveSubscription } = require('../middleware/subscription.middleware');
const { ROLES } = require('../utils/roles');
const billingCtrl = require('../controllers/billing.controller');
const outsourceCtrl = require('../controllers/outsource.controller');

// The outside lab's report: checked for size again in the controller (10 MB).
const reportUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 11 * 1024 * 1024 } });

router.use(authenticate, requireActiveSubscription);

// Bill creation itself stays Front-Office-only - that's FrontDesk.jsx's job.
// The test-price list is also needed by Manager from the Edit Order screen
// (adding a test to an already-billed order), so it isn't Front-Office-only.
router.get('/test-prices', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.listTestPrices);
router.get('/packages', requireRole(ROLES.FRONT_OFFICE), billingCtrl.listPackages);
router.get('/payors', requireRole(ROLES.FRONT_OFFICE), billingCtrl.listPayors);
router.get('/payors/:id/test-prices', requireRole(ROLES.FRONT_OFFICE), billingCtrl.listPayorTestPrices);
router.post('/bills', requireRole(ROLES.FRONT_OFFICE), billingCtrl.createBill);

// The Orders screen itself (list, print/receipt view, cancel & refund) is
// also usable by Manager, so they can reach the same screen to configure
// and use cancellation/refund without needing Front Office to do it for them.
router.get('/bills', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.listBills);
router.get('/bills/:id', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.getBill);
router.get('/bills/:id/audit', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.getBillAudit);
router.put('/bills/:billId/items/:itemId/cancel', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.cancelBillItem);
router.put('/bills/:billId/cancel-items', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.cancelBillItems);
router.post('/bills/:billId/items', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.addBillItem);
router.put('/bills/:billId/discount', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.applyPostBillingDiscount);
router.put('/bills/:billId/discounts/:discountId/cancel', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.cancelPostBillingDiscount);
router.post('/bills/:billId/due-payments', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.recordDuePayment);
router.post('/bills/:billId/share', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), billingCtrl.shareBill);
// Outsourced reports (when Chief Admin has turned them on for the client).
router.get('/outsource-labs', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), outsourceCtrl.listActiveLabs);
router.put('/bills/:billId/outsource', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), outsourceCtrl.setBillLab);
router.post('/bills/:billId/outsource/report', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), reportUpload.single('report'), outsourceCtrl.uploadReport);
router.delete('/bills/:billId/outsource/reports/:reportId', requireRole(ROLES.FRONT_OFFICE, ROLES.MANAGER), outsourceCtrl.deleteReport);

module.exports = router;
