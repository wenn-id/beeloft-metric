import { D1PlatformRepository } from '../storage/d1Repository.js';
import { NodeFilePlatformRepository } from '../storage/nodeFileRepository.js';
import type { InvitationRow } from '../types.js';

// The invite API no longer returns the activation token/URL (it is only emailed to the invitee),
// so tests that need to accept an invitation read the token at the storage boundary instead.
let lastToken: string | null = null;

for (const proto of [D1PlatformRepository.prototype, NodeFilePlatformRepository.prototype]) {
  const original = proto.createInvitation;
  proto.createInvitation = function (this: unknown, inv: InvitationRow, memberId?: string) {
    lastToken = inv.token;
    return original.call(this as never, inv, memberId);
  };
}

/** Token of the most recently created invitation in this test file. */
export function lastInviteToken(): string {
  if (!lastToken) throw new Error('No invitation has been created yet.');
  return lastToken;
}
