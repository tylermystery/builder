// Text placed inside single quotes in an Airtable formula. Without this, a quote or backslash in it
// would end the text early and change what the formula means.
const formulaText = value => String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

module.exports = { formulaText };
