"""Property-based tests for tools/public_text_check.py (Hypothesis). The example tests stay in
test_public_text_check.py.

python3 -m unittest discover -s tools -p 'test_public_text_check_property.py'
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pbt_settings  # noqa: F401,E402
from hypothesis import assume, given, strategies as st  # noqa: E402

import public_text_check as ptc  # noqa: E402

KINDS = {"host", "ip", "email", "posture"}
label = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789", min_size=1, max_size=10)
octet = st.integers(0, 255)
ipv4 = st.tuples(octet, octet, octet, octet).map(lambda t: ".".join(map(str, t)))
# Single lines of prose with no digits-and-dots runs, so they hold no accidental findings.
clean_line = st.text(alphabet="abcdefghij klmnop,;:!?-_()", max_size=40)


def pairs(text, **kw):
    return [(f.kind, f.text) for f in ptc.check_text(text, "x", **kw)]


class CheckTextProperties(unittest.TestCase):
    @given(st.text())
    def test_never_throws_and_every_finding_quotes_the_input(self, text):
        for f in ptc.check_text(text, "x"):
            self.assertIn(f.kind, KINDS)
            self.assertIn(f.text, text)
            self.assertTrue(f.annotation().startswith("::error"))

    @given(st.text(), st.text())
    def test_lines_are_checked_independently(self, a, b):
        # Splitting the text at a line break never changes what is found.
        a, b = a.replace("\n", " ").replace("\r", " "), b.replace("\n", " ").replace("\r", " ")
        assume("\x0b" not in a + b and "\x0c" not in a + b and "\x1c" not in a + b)
        assume(not any(c in (a + b) for c in "\x1d\x1e\x85  "))
        self.assertEqual(pairs(a + "\n" + b), pairs(a) + pairs(b))

    @given(st.text(), clean_line)
    def test_appending_a_clean_line_adds_nothing(self, text, extra):
        self.assertEqual(pairs(text + "\n" + extra), pairs(text))

    @given(st.text())
    def test_allowing_hosts_only_removes_host_findings(self, text):
        strict, relaxed = pairs(text), pairs(text, hosts_allowed=True)
        self.assertEqual([p for p in strict if p[0] != "host"], relaxed)

    @given(st.text(), st.integers(0, 50))
    def test_line_numbers(self, text, offset):
        lines = text.splitlines()
        found = ptc.check_text(text, "x", line_offset=offset)
        if offset == 0:
            self.assertTrue(all(f.line == 0 for f in found))
        else:
            self.assertTrue(all(offset + 1 <= f.line <= offset + len(lines) for f in found))
            self.assertEqual([f.line for f in found], sorted(f.line for f in found))


class DetectionProperties(unittest.TestCase):
    @given(ipv4, st.sampled_from(["", "/8", "/24", "/32"]), clean_line, clean_line)
    def test_any_ipv4_is_flagged_unless_loopback_or_unspecified(self, ip, cidr, pre, post):
        text = f"{pre} {ip}{cidr} {post}"
        flagged = [t for k, t in pairs(text) if k == "ip"]
        if ip in ptc.FINE_IPS and not cidr:
            self.assertEqual(flagged, [])
        else:
            # Anything else, including an exempt address with a range suffix, is flagged whole.
            self.assertEqual(flagged, [ip + cidr])

    @given(label, st.sampled_from(["workers.dev", "run.app", "appspot.com", "firebaseio.com", "cloudfunctions.net"]))
    def test_private_hosts_are_flagged_and_exempt_in_host_files(self, sub, suffix):
        host = f"{sub}.{suffix}"
        self.assertIn(("host", host), pairs(f"call https://{host}/x"))
        self.assertNotIn("host", [k for k, _ in pairs(f"call {host}", hosts_allowed=True)])

    @given(label, label)
    def test_private_email_is_flagged_and_exempt_domains_are_not(self, local, dom):
        assume(local.lower() != "noreply")  # a bare noreply@ local part is exempt by design
        self.assertEqual(pairs(f"{local}@zz{dom}.io"), [("email", f"{local}@zz{dom}.io")])
        for fine in (f"{local}@example.com", f"{local}@users.noreply.github.com", f"{local}@anthropic.com"):
            self.assertEqual(pairs(fine), [])



if __name__ == "__main__":
    unittest.main()
