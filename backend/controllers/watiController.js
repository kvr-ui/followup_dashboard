const whatsapp = require('../services/whatsapp');

async function getTemplates(req, res) {
  const result = await whatsapp.getTemplates();
  res.json({
    success: true,
    configured: whatsapp.isConfigured(),
    templates: result.templates || [],
    error: result.error || null,
  });
}

module.exports = { getTemplates };
