import {createHash} from 'node:crypto';

// This commitment binds both ordered ID/slug pairs and a private 256-bit nonce.
// Only its opening belongs in the protected environment. Never log it.
const approvedDigest = '0bb5f008e7ff1dd474b2db4ac8125475faca448af8441a7603b674a0dc18657d';

export function readApprovedB2Scope(raw) {
  if (typeof raw !== 'string' || raw.length > 2048 ||
      createHash('sha256').update(raw).digest('hex') !== approvedDigest) {
    throw new Error('B2_GATE_PRIVATE_SCOPE');
  }
  return JSON.parse(raw).organizations;
}
