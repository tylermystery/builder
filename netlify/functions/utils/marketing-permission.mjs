/** Marketing email goes only to people who said yes to it. Having written to a store before is not a yes. */
export const mayGetMarketing = contact =>
    contact?.relationshipState === 'substantiated_relationship' && contact.marketingPermission === 'explicit_opt_in';
