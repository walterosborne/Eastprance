import { resolveRequestIdentity } from './requestIdentity.js';

export async function readCurrentUser(request) {
  const identity = await resolveRequestIdentity(request);
  const local = identity.source === 'hardcoded-fallback';
  const myId = local ? identity.network_id : identity.employeeId;
  return {
    ...identity,
    identity_source: identity.source,
    my_id: myId,
    network_id: identity.onPremisesSamAccountName || identity.network_id,
    name: identity.displayName || identity.name || myId
  };
}
