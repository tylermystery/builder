export const MATURITY_BATCH_SIZE = 30;
export const sharedMaturityItemId = /^(?:rec[A-Za-z0-9]{10,20}|public-[1-9]\d{0,9}|(?:manual|ai|solution)-[\w-]{1,140})$/;

export function isDraftMaturity(shared, automatic) {
    return (shared ?? automatic) < 80;
}
