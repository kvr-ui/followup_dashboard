// The WhatsApp provider this dashboard sends through and reads chats from:
// WHATSAPP_PROVIDER=wati (default) or wacrm, our own FOCAS CRM. Switching back
// is changing the variable and restarting; chats saved from either one are kept.

const { WHATSAPP_PROVIDER } = require('../config/env');

const PROVIDERS = {
  wati: { label: 'WATI', client: require('./wati') },
  wacrm: { label: 'FOCAS CRM', client: require('./wacrm') },
};

if (!PROVIDERS[WHATSAPP_PROVIDER]) {
  console.warn(`[whatsapp] unknown WHATSAPP_PROVIDER "${WHATSAPP_PROVIDER}", using wati`);
}
const provider = PROVIDERS[WHATSAPP_PROVIDER] ? WHATSAPP_PROVIDER : 'wati';
const { label, client } = PROVIDERS[provider];

module.exports = {
  provider,
  label,
  isConfigured: client.isConfigured,
  getTemplates: client.getTemplates,
  sendTemplate: client.sendTemplate,
};
