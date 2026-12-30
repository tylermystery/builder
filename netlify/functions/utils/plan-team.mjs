// Who is on a plan, as saved on the plan itself.
export const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);

export function getPlanTeam(session) {
    const fields = session?.fields || {};
    const members = Array.isArray(fields.Collaborators) ? fields.Collaborators.filter(isRecordId) : [];
    let activity;
    try {
        activity = JSON.parse(fields['Items with Variations'] || '{}')?.planActivity;
    } catch {
        return { members, creatorId: null, owners: [] };
    }
    const creatorId = activity?.createdBy || (!activity ? members[0] : null);
    const owners = Array.isArray(activity?.owners) ? activity.owners.filter(isRecordId) : [];
    return { members, creatorId: isRecordId(creatorId) ? creatorId : null, owners };
}
