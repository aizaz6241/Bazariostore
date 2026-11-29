import mongoose from 'mongoose';

/**
 * A person's own Dosti Khata connection (Profile → Connectors → Dosti Khata).
 * The key is kept encrypted (AES-256-GCM, lib/utils/dostiKhata.js) and is never shown again;
 * only its last 4 characters. keyHash stops one key being connected to two accounts.
 * off = the person disconnected (also switches off an older server-side link for him).
 */
const dostiLinkSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'PortalMember', required: true, unique: true },
    keyEnc: { type: String, default: '' },
    keyHash: { type: String, default: undefined },
    hint: { type: String, default: '' },
    off: { type: Boolean, default: false },
    connectedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
dostiLinkSchema.index({ keyHash: 1 }, { unique: true, sparse: true });

export default mongoose.models.PortalDostiLink || mongoose.model('PortalDostiLink', dostiLinkSchema);
