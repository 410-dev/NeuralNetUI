import { BlockList, isIP } from "node:net";

/**
 * The one place that says what kind of address a host is. `private` covers everything on the owner's side of the
 * router: loopback, LAN and Tailscale (100.64.0.0/10). `blocked` is never reachable for anyone: link-local (cloud
 * metadata), reserved ranges, and the IPv6 forms that carry an IPv4 address and would slip past the IPv4 rules.
 */
export type AddressClass = "public" | "private" | "blocked";

const list = (entries: string[]) => {
  const blocks = new BlockList();
  for (const entry of entries) { const [address, prefix] = entry.split("/"); blocks.addSubnet(address, Number(prefix), address.includes(":") ? "ipv6" : "ipv4"); }
  return blocks;
};
const PRIVATE = list(["10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7"]);
const BLOCKED = list(["0.0.0.0/8", "169.254.0.0/16", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
  "::/128", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/32", "2001:db8::/32", "2002::/16", "fe80::/10", "fec0::/10", "ff00::/8"]);
/** IPv4 inside IPv6, mapped (::ffff:a.b.c.d) or the old compatible form (::a.b.c.d). BlockList would read the first as IPv4. */
const EMBEDDED = /^(?:0*:){2,}(?:ffff:)?(?:\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}:[0-9a-f]{1,4})$/;

export function classifyAddress(address: string): AddressClass {
  const value = address.toLowerCase().split("%")[0].replace(/^\[|\]$/g, "");
  const version = isIP(value);
  if (!version) return "blocked";
  if (version === 6 && (EMBEDDED.test(value) || value.startsWith("::ffff:"))) return "blocked";
  const family = version === 4 ? "ipv4" : "ipv6";
  if (BLOCKED.check(value, family)) return "blocked";
  return PRIVATE.check(value, family) ? "private" : "public";
}
