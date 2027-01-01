// Fetches an address someone typed in (a calendar, a business's website), on the public internet only.
// Every address is checked as it is connected to, so redirects and DNS changes are covered too.
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const fetch = require('node-fetch');

const privateV4 = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
    privateV4.addSubnet(address, bits, 'ipv4');
}
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
// Ranges that carry an IPv4 address inside them.
const wrappedV6 = new net.BlockList();
wrappedV6.addSubnet('2001::', 32, 'ipv6');
wrappedV6.addSubnet('2002::', 16, 'ipv6');

function isPublicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) return !privateV4.check(address, 'ipv4');
    return family === 6 && publicV6.check(address, 'ipv6') && !wrappedV6.check(address, 'ipv6');
}

const refuse = () => Object.assign(new Error('Only public web addresses can be used.'), { code: 'NOT_PUBLIC' });

function lookupPublic(hostname, options, callback, resolve = dns.lookup) {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error);
        if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return callback(refuse());
        if (options.all) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
    });
}

// node-fetch asks for an agent for the first address and for each redirect.
function publicAgent({ protocol, hostname }) {
    const host = String(hostname || '').replace(/^\[|\]$/g, '');
    if (!host || (net.isIP(host) && !isPublicAddress(host))) throw refuse();
    return new (protocol === 'https:' ? https : http).Agent({ lookup: (name, options, callback) => lookupPublic(name, options, callback) });
}

async function publicFetch(url, options = {}) {
    let parsed;
    try { parsed = new URL(url); } catch { throw refuse(); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw refuse();
    publicAgent(parsed);
    return fetch(url, { ...options, agent: publicAgent });
}

module.exports = { isPublicAddress, lookupPublic, publicFetch };
