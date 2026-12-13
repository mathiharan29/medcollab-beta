/**
 * Voice / video call between the two people of a 1:1 direct chat
 * (beta 12-14, item 7). The media flows phone-to-phone (WebRTC); Vocle's
 * server only rings the other phone, relays the connection set-up and
 * keeps this record for the chat's call log. No audio or video is stored.
 */
const mongoose = require('mongoose');

const CALL_STATUS = {
  RINGING: 'ringing',
  ACTIVE: 'active',
  ENDED: 'ended',
  MISSED: 'missed',
  DECLINED: 'declined',
  FAILED: 'failed',
};

const callSchema = new mongoose.Schema(
  {
    channelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Channel', required: true, index: true },
    callerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    calleeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    kind: { type: String, enum: ['audio', 'video'], required: true },
    status: { type: String, enum: Object.values(CALL_STATUS), default: CALL_STATUS.RINGING, index: true },
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    endedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    durationSec: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const Call = mongoose.models.Call || mongoose.model('Call', callSchema);

module.exports = { Call, CALL_STATUS };
