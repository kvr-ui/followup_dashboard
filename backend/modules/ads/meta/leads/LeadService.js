const { toNumber } = require('../utils/normalize');

// The names travel with the lead so the lead page can show them even for an ad,
// ad set or campaign the ads sync has not (or no longer) mirrored.
const LEAD_FIELDS = [
  'id',
  'created_time',
  'ad_id',
  'ad_name',
  'adset_id',
  'adset_name',
  'campaign_id',
  'campaign_name',
  'form_id',
  'field_data',
];

const LEAD_FORM_FIELDS = ['id', 'name', 'status', 'leads_count'];

function normalizeFieldData(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) => ({
    name: entry.name ?? '',
    values: Array.isArray(entry.values) ? entry.values : [],
  }));
}

/** @returns {import('../types').Lead} */
function normalizeLead(raw) {
  return {
    id: raw.id,
    createdTime: raw.created_time ?? null,
    adId: raw.ad_id ?? null,
    adName: raw.ad_name ?? null,
    adsetId: raw.adset_id ?? null,
    adsetName: raw.adset_name ?? null,
    formId: raw.form_id ?? null,
    campaignId: raw.campaign_id ?? null,
    campaignName: raw.campaign_name ?? null,
    fieldData: normalizeFieldData(raw.field_data),
  };
}

/** @returns {import('../types').LeadForm} */
function normalizeLeadForm(raw) {
  return {
    id: raw.id,
    name: raw.name ?? '',
    status: raw.status ?? null,
    leadsCount: toNumber(raw.leads_count),
  };
}

class LeadService {
  /** @param {import('../client/MetaClient').MetaClient} client */
  constructor(client) {
    this.client = client;
  }

  /**
   * Fetch all leads submitted against a specific lead form.
   * @param {string} formId
   * @param {{sinceMs?: number}} [options] only leads submitted after this time
   */
  async getLeads(formId, { sinceMs } = {}) {
    if (!formId) throw new Error('LeadService.getLeads requires a formId');
    const raw = await this.client.getEdge(`/${formId}/leads`, {
      fields: LEAD_FIELDS.join(','),
      limit: 200,
      filtering: sinceMs
        ? JSON.stringify([
            { field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(sinceMs / 1000) },
          ])
        : undefined,
    });
    return raw.map(normalizeLead);
  }

  /**
   * Fetch the lead generation forms belonging to a Facebook Page.
   * @param {string} pageId
   */
  async getForms(pageId) {
    if (!pageId) throw new Error('LeadService.getForms requires a pageId');
    // `leadgen_forms` only answers to a PAGE access token. A system-user token
    // with access to the Page can mint one, so it is read first and used for
    // this one edge.
    const page = await this.client.get(`/${pageId}`, { fields: 'access_token' });
    const raw = await this.client.getEdge(`/${pageId}/leadgen_forms`, {
      fields: LEAD_FORM_FIELDS.join(','),
      limit: 100,
      access_token: page && page.access_token ? page.access_token : undefined,
    });
    return raw.map(normalizeLeadForm);
  }

  /**
   * One lead form's own fields (its name, for display).
   * @param {string} formId
   */
  async getForm(formId) {
    if (!formId) throw new Error('LeadService.getForm requires a formId');
    return normalizeLeadForm(await this.client.get(`/${formId}`, { fields: 'id,name,status' }));
  }
}

module.exports = { LeadService, normalizeLead, normalizeLeadForm };
