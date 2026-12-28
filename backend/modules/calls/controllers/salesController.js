const Deal = require('../models/Deal');
const { ownerScope } = require('../services/ownerScope');

/**
 * GET /api/sales — every won deal ("Closed with Sale" in Bigin) with its value.
 *
 * The Sales page adds these up per month and rep, so the monthly totals and the
 * list under them always come from the same rows. The month is the deal's Closing
 * Date; deals without one are still returned, so no sale goes missing.
 *
 * Not admin-only: a rep gets their own sales, pinned server-side by ownerScope.
 */
async function listSales(req, res) {
  try {
    const scope = ownerScope(req);
    const deals = scope
      ? await Deal.find(
          { ...scope, outcome: 'won' },
          {
            zohoId: 1, name: 1, contactName: 1, contactPhone: 1, contactPhoneKey: 1,
            ownerName: 1, ownerEmail: 1, closingDate: 1, amount: 1, 'products.name': 1,
          }
        )
          .sort({ closingDate: -1 })
          .lean()
      : [];

    const data = deals.map((d) => ({
      id: d.zohoId,
      dealName: d.name || null,
      contactName: d.contactName || null,
      contactPhone: d.contactPhone || null,
      phoneKey: d.contactPhoneKey || null,
      ownerName: d.ownerName || null,
      ownerEmail: d.ownerEmail || null,
      closingDate: d.closingDate || null,
      amount: Number(d.amount) || 0,
      products: (d.products || []).map((p) => p.name).filter(Boolean),
    }));

    res.json({
      success: true,
      count: data.length,
      totalValue: Math.round(data.reduce((sum, d) => sum + d.amount, 0)),
      data,
    });
  } catch (err) {
    console.error('Sales failed:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load sales' });
  }
}

module.exports = { listSales };
