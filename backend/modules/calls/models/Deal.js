const mongoose = require('mongoose');

// Every Bigin deal we know about — won, lost, or still open.
// Calls are tagged with the outcome so we can compare winning vs losing calls.
const dealSchema = new mongoose.Schema(
  {
    zohoId: { type: String, required: true, unique: true, index: true },

    name: String,
    stage: { type: String, index: true },
    // Normalised outcome derived from the stage.
    outcome: {
      type: String,
      enum: ['won', 'lost', 'open'],
      default: 'open',
      index: true,
    },

    closingDate: String,
    amount: { type: Number, default: 0 },

    // WHY the deal was lost — Bigin's custom `Reasons` picklist
    // (Consistent NR, Wrong Course/Level, Cold, Financial Aid, Class Timing Issue,
    // Not Joining, ICAI not Registered, …). Deliberately a free string, not an enum:
    // the picklist grows in Bigin (8 -> 14 options in July 2026) and an enum would
    // silently reject every new value.
    // Only meaningful for lost deals. Not in the webhook payload — fetched by deal id.
    lostReason: { type: String, default: null, index: true },

    // Bigin's custom `Up_Scale` picklist — which course the lead was upsold to
    // ("Inter G1 - Closed with Sale - (Upsell - Inter G2)"). Tracks whether a sale
    // grew beyond what the lead first asked for. Also absent from the webhook.
    upScale: { type: String, default: null, index: true },

    // Bigin's custom `Installment` currency field — the balance the lead still OWES
    // on a won deal (they bought on an instalment plan). It is the pending amount,
    // NOT the amount paid: paid = amount - installment.
    //
    // A number, not a picklist: null means "not set", 0 means "set to zero" — keep
    // them distinct. 0 is how a deal leaves the pending list once it's paid off, so
    // collapsing null and 0 would silently mark unrecorded deals as settled.
    // Absent from the webhook like the other custom fields, so fetched by deal id.
    installment: { type: Number, default: null },

    // THE PITCH — three custom fields on the Bigin deal: a "Pitched" checkbox,
    // the date it was pitched, and the "Course Category" picklist (F2F -
    // Intermediate, FS - 10, …). Set from the dashboard's deal form or in Bigin.
    // Their API names are resolved from Bigin's metadata by label (see
    // modules/deals/services/dealFields.js). Absent from the webhook, like the
    // other custom fields, so fetched by deal id.
    //
    // pitched is tri-state on purpose: null = never read, false = not pitched.
    pitched: { type: Boolean, default: null, index: true },
    pitchedDate: { type: String, default: null }, // YYYY-MM-DD, as Bigin stores dates
    courseCategory: { type: String, default: null, index: true },

    ownerName: String,
    ownerEmail: { type: String, index: true },
    // Bigin's user id for the owner. The deal form needs it to assign a new deal
    // (Owner: {id}), and this token cannot read Bigin's /users — so the id is
    // remembered from every record that carries it. Null on deals synced before.
    ownerId: { type: String, default: null, index: true },

    contactId: { type: String, index: true },
    contactName: String,

    // WHERE THE SALE CAME FROM — copied off the contact, denormalised onto the deal.
    //
    // The channel lives on the CONTACT in Bigin (`Contacts.Lead_Source1`), not on
    // the deal, so answering "which source closed" would otherwise mean joining
    // 6.9k contacts to 6.5k deals across an API boundary on every page load. It is
    // copied here at upsert time instead, which turns the question into one indexed
    // aggregation.
    //
    // Both forms are stored, deliberately:
    //   leadSource     exactly what a rep typed ("ig", "Whatsapp Dms") — the audit
    //                  trail, and the only way to spot a new spelling appearing
    //   leadSourceKey  canonicalSource() of it — what the dashboard groups on
    // Recomputing the key from the raw value at query time would mean an
    // aggregation that can't use an index, and a mapping that silently changes
    // history every time the rules are edited.
    leadSource: { type: String, default: null },
    leadSourceKey: { type: String, default: null, index: true },

    // Meta's own lead id, stamped on the contact by Bigin's LeadChain extension.
    // The exact join key from a SALE back to the ad that paid for it — no phone
    // matching, no name fuzzing. Null unless the field held a real numeric id
    // (the team types notes into it too — see metaLeadId()).
    socialLeadId: { type: String, default: null, index: true },
    contactPhone: { type: String, index: true },
    // Strict last-10-digit key of contactPhone — the indexed join key that matches
    // this deal to its calls (Call.phoneKeys) by equality, not a regex suffix scan.
    contactPhoneKey: { type: String, default: null, index: true },

    // What was actually sold — Bigin's `Associated_Products` subform on the deal.
    // Not a field on the list endpoint, so it never arrives in the webhook and
    // isn't in a page of deals either; it costs a read of the deal record.
    //
    // In practice only WON deals carry products (the team attaches them when the
    // sale is made) — lost deals are ~4% populated, so don't read a win rate out
    // of this.
    products: {
      type: [
        {
          id: String,
          name: String,
          quantity: Number,
          listPrice: Number,
          discount: Number,
          total: Number, // line total after discount — the real revenue
          _id: false,
        },
      ],
      default: [],
    },

    modifiedTime: Date,
    // Bigin's Created_Time — when the deal (our SQL) was opened. Null on deals
    // stored before this field existed; their mirror createdAt stands in.
    createdTime: { type: Date, default: null },
    // How we learned about it: the Bigin webhook, our reconcile poll, or a deal
    // created / edited from the dashboard's own form.
    source: { type: String, enum: ['webhook', 'poll', 'backfill', 'dashboard'], default: 'poll' },
  },
  { timestamps: true }
);

// afterCallStored looks up "the most recently closed deal for this contact":
// match by phone key + outcome, newest first. This compound index serves that
// query (equality on the first two fields, sort on the third) in one seek.
dealSchema.index({ contactPhoneKey: 1, outcome: 1, modifiedTime: -1 });

// The installments view asks "which of MY won deals still owe money, oldest first".
// Equality on ownerEmail + outcome, range on installment, sort on closingDate.
dealSchema.index({ ownerEmail: 1, outcome: 1, installment: 1, closingDate: 1 });

// The Sources panel groups closed deals by channel within a closing-date window.
// Equality on outcome, then the group key, then the range — the order the
// aggregation's $match/$group actually consume them.
dealSchema.index({ outcome: 1, leadSourceKey: 1, closingDate: 1 });

module.exports = mongoose.model('Deal', dealSchema);
