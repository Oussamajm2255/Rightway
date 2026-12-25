const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const rules = require('../validators/assistant');
const assistant = require('../controllers/assistant');

router.use(authenticate, authorize('SUPER_ADMIN'));

router.get('/', assistant.getHome);
router.put('/settings', rules.settingsRules, assistant.saveSettings);
router.delete('/mutes/:topic', rules.topicRules, assistant.unmuteTopic);

router.post('/ask', rules.askRules, assistant.ask);
router.get('/conversations', rules.searchRules, assistant.listConversations);
router.get('/conversations/:id', rules.conversationRules, assistant.getConversation);
router.get('/conversations/:id/live', rules.conversationRules, assistant.followAnswer);
router.post('/conversations/:id/stop', rules.conversationRules, assistant.stopAnswer);
router.put('/conversations/:id', rules.renameRules, assistant.renameConversation);
router.delete('/conversations/:id', rules.conversationRules, assistant.deleteConversation);

router.get('/flash', assistant.getFlash);
router.post('/alerts/:id/shown', rules.alertRules, assistant.markShown);
router.post('/alerts/:id/close', rules.alertRules, assistant.closeAlert);
router.post('/alerts/:id/mute', rules.alertRules, assistant.muteAlert);

module.exports = router;
